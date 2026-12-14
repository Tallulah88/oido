"""Isolated live DSP and factory state; no physical device or original preference writes."""
import collections
import contextlib
from datetime import datetime
import hashlib
import heapq
import itertools
import io
import json
import math
import os
from pathlib import Path
import re
import socket
import subprocess
import time
import urllib.request
import uuid
import xml.etree.ElementTree as ET

import numpy as np
from pedalboard import Convolution, load_plugin
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent


def _latest(pattern_root, pattern, inner=""):
    """Newest installed Pianoteq by version number; environment variables override discovery."""
    candidates = []
    for found in Path(pattern_root).glob(pattern):
        version = re.search(r"(\d+)(?:\.(\d+))?", found.name)
        target = found / inner if inner else found
        if version and target.exists():
            candidates.append(((int(version.group(1)), int(version.group(2) or 0)), target))
    return str(max(candidates)[1]) if candidates else ""


PRESET = os.environ.get("OIDO_PIANOTEQ_PRESET") or "Shigeru Kawai SK-EX Warm"
def _plugin():
    bundle = _latest(r"C:\Program Files\Common Files\VST3", "Pianoteq *.vst3", r"Contents\x86_64-win")
    return next((str(p) for p in Path(bundle).glob("*.vst3")), "") if bundle else ""


def _standalone():
    folder = _latest(r"C:\Program Files\Modartt", "Pianoteq *")
    return next((str(p) for p in Path(folder).glob("Pianoteq *.exe")
                 if not re.search(r"setup|uninst", p.name, re.I)), "") if folder else ""


PLUGIN = os.environ.get("OIDO_PIANOTEQ_VST3") or _plugin()
STANDALONE = os.environ.get("OIDO_PIANOTEQ_EXE") or _standalone()
RATE = 44100
RATES = (44100, 48000)
# Musical controllers reaching the instrument. CC88 is MIDI's high-resolution velocity prefix
# (sent by e.g. Yamaha Clavinovas); Pianoteq refines note velocity with it and no parameter changes.
MUSICAL_CC = frozenset((64, 66, 67, 88, 120, 123))
IR = ROOT / "public" / "ir" / "clp825-bass-boost.wav"
RUNTIME = Path(os.environ["LOCALAPPDATA"]) / "Oido" / "runtime"
SNAPSHOT_DIRECTORY = RUNTIME / "live-warm"
SNAPSHOT_METADATA = "warm-snapshot.json"


@contextlib.contextmanager
def private_directory(directory):
    directory.mkdir(parents=True, exist_ok=True)
    previous = Path.cwd()
    try:
        os.chdir(directory)
        yield
    finally:
        os.chdir(previous)


def restrict_private_directory(directory):
    directory.mkdir(parents=True, exist_ok=True)
    identity = subprocess.run(["whoami", "/user", "/fo", "csv", "/nh"],
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    sid = re.search(rb'"(S-\d+(?:-\d+)+)"', identity.stdout)
    if identity.returncode or sid is None:
        raise RuntimeError("Cannot identify the executing user for private state permissions")
    result = subprocess.run([
        "icacls", str(directory), "/inheritance:r", "/grant:r",
        "*" + sid[1].decode("ascii") + ":(OI)(CI)F",
        "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if result.returncode:
        raise RuntimeError("Cannot restrict our private state/preferences directory")


def exact_preset_in_state(plugin):
    xml = ET.fromstring(plugin.raw_state[8:].rstrip(b"\0"))
    count, encoded = xml.find("IComponent").text.split(".", 1)
    alphabet = ".ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+"
    bits = sum(alphabet.index(c) << (i * 6) for i, c in enumerate(encoded))
    component = bits.to_bytes((len(encoded) * 6 + 7) // 8, "little")[:int(count)]
    return (PRESET.encode() + b"\0") in component and b"EQ_Test" not in component


def compare_factory_parameters(plugin, parameters):
    by_name = {parameter.name: parameter for parameter in plugin._parameters}
    if not parameters or any(p["name"] not in by_name for p in parameters):
        raise RuntimeError("Factory reference parameters cannot all be matched to the VST")
    differences = [abs(p["normalized_value"] - by_name[p["name"]].raw_value) for p in parameters]
    if any(not math.isfinite(value) or value > 1e-6 for value in differences):
        raise RuntimeError("Native default is not the original Warm factory preset; output refused")
    return {"factoryParametersCompared": len(parameters),
            "maximumNormalizedFactoryDifference": max(differences)}


def native_parameters(plugin):
    return [{"name": parameter.name, "normalized_value": parameter.raw_value}
            for parameter in plugin._parameters]


def compare_native_parameters(plugin, parameters):
    actual = native_parameters(plugin)
    if len(actual) != len(parameters) or any(a["name"] != b["name"]
                                           for a, b in zip(actual, parameters)):
        raise RuntimeError("Full native parameter layout differs from the verified snapshot")
    differences = [abs(a["normalized_value"] - b["normalized_value"])
                   for a, b in zip(actual, parameters)]
    if not differences or any(not math.isfinite(value) or value > 1e-6 for value in differences):
        raise RuntimeError("Full native parameters were not restored from the verified snapshot")
    return {"allNativeParametersCompared": len(actual),
            "maximumNormalizedNativeDifference": max(differences)}


def restore_verified_state(plugin, state, metadata):
    if plugin.name != metadata["plugin"] or plugin.version != metadata["version"]:
        raise RuntimeError("Private Warm snapshot belongs to a different plugin/version")
    if hashlib.sha256(state).hexdigest() != metadata["stateSha256"]:
        raise RuntimeError("Private Warm snapshot integrity failed; output refused")
    type(plugin).raw_state.__set__(plugin, state)
    plugin.reset()
    if not plugin.is_instrument or not exact_preset_in_state(plugin):
        raise RuntimeError("Full-state restoration did not recover original Warm")
    return {**compare_factory_parameters(plugin, metadata["factoryParameters"]),
            **compare_native_parameters(plugin, metadata["nativeParameters"]),
            "factoryStateSha256Verified": True}


def make_snapshot_metadata(plugin, parameters, state):
    if len(parameters) != 215 or not exact_preset_in_state(plugin):
        raise RuntimeError("Snapshot requires the independently verified original Warm")
    compare_factory_parameters(plugin, parameters)
    return {
        "schema": 1, "plugin": plugin.name, "version": plugin.version, "preset": PRESET,
        "createdAt": datetime.now().astimezone().isoformat(),
        "stateBytes": len(state), "stateSha256": hashlib.sha256(state).hexdigest(),
        "referenceModified": False,
        "factoryParameters": [{"name": p["name"], "normalized_value": p["normalized_value"]}
                              for p in parameters],
        "nativeParameters": native_parameters(plugin),
    }


def write_snapshot(state, metadata):
    if not metadata.get("sameInstanceVerified") or not metadata.get("secondInstanceVerified"):
        raise RuntimeError("Unproven cross-instance state cannot become the private snapshot")
    if hashlib.sha256(state).hexdigest() != metadata["stateSha256"]:
        raise RuntimeError("Snapshot bytes changed before persistence")
    restrict_private_directory(SNAPSHOT_DIRECTORY)
    filename = f"warm-state-{uuid.uuid4().hex}.bin"
    metadata = dict(metadata, stateFile=filename)
    with private_directory(SNAPSHOT_DIRECTORY):
        previous = None
        if Path(SNAPSHOT_METADATA).exists():
            try:
                previous = json.loads(Path(SNAPSHOT_METADATA).read_text(encoding="utf-8")).get("stateFile")
            except (ValueError, AttributeError):
                pass
        try:
            with Path(filename).open("xb") as output:
                output.write(state)
                output.flush()
                os.fsync(output.fileno())
            with Path(SNAPSHOT_METADATA + ".new").open("w", encoding="utf-8") as output:
                json.dump(metadata, output, allow_nan=False)
                output.flush()
                os.fsync(output.fileno())
            # Publish metadata last; readers never pair a new payload with old metadata.
            os.replace(SNAPSHOT_METADATA + ".new", SNAPSHOT_METADATA)
        except BaseException:
            Path(filename).unlink(missing_ok=True)
            Path(SNAPSHOT_METADATA + ".new").unlink(missing_ok=True)
            raise
        if previous and previous != filename and snapshot_filename(previous):
            Path(previous).unlink(missing_ok=True)
    return metadata


def snapshot_filename(name):
    return (isinstance(name, str) and name.startswith("warm-state-") and name.endswith(".bin") and
            len(name) == len("warm-state-") + 32 + len(".bin") and
            all(c in "0123456789abcdef" for c in name[len("warm-state-"):-4]))


def read_snapshot():
    path = SNAPSHOT_DIRECTORY / SNAPSHOT_METADATA
    if not path.exists():
        return None
    try:
        metadata = json.loads(path.read_text(encoding="utf-8"))
        if (metadata["schema"] != 1 or metadata["preset"] != PRESET or
                metadata["referenceModified"] is not False or
                metadata["sameInstanceVerified"] is not True or
                metadata["secondInstanceVerified"] is not True or
                not snapshot_filename(metadata["stateFile"]) or
                len(metadata["factoryParameters"]) != 215 or
                not 1 <= metadata["stateBytes"] <= 4 * 1024 * 1024):
            raise ValueError("Invalid snapshot metadata")
        for parameters in (metadata["factoryParameters"], metadata["nativeParameters"]):
            if not 1 <= len(parameters) <= 8192 or any(
                    not isinstance(p["name"], str) or
                    type(p["normalized_value"]) not in (int, float) or
                    not math.isfinite(p["normalized_value"]) or
                    not 0 <= p["normalized_value"] <= 1 for p in parameters):
                raise ValueError("Invalid snapshot parameter reference")
        state = (SNAPSHOT_DIRECTORY / metadata["stateFile"]).read_bytes()
        if len(state) != metadata["stateBytes"] or hashlib.sha256(state).hexdigest() != metadata["stateSha256"]:
            raise ValueError("Snapshot integrity failed")
        return state, metadata
    except (OSError, ValueError, KeyError, TypeError):
        raise RuntimeError("Private Warm snapshot is invalid; no default-preset fallback") from None


def factory_reference():
    """Read-only, MIDI-disabled private preferences; no physical output is configured."""
    directory_name = f"live-reference-{uuid.uuid4().hex}"
    private = RUNTIME / directory_name / "Pianoteq93.prefs"
    process = None
    with socket.socket() as reserve:
        reserve.bind(("127.0.0.1", 0))
        port = reserve.getsockname()[1]
    url = f"http://127.0.0.1:{port}/jsonrpc"

    def rpc(method):
        request = urllib.request.Request(url, json.dumps({
            "jsonrpc": "2.0", "id": 1, "method": method, "params": [],
        }).encode(), {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=3) as response:
            result = json.load(response)
        if "error" in result:
            raise RuntimeError("Our factory reference RPC failed")
        return result["result"]

    try:
        restrict_private_directory(private.parent)
        with private_directory(RUNTIME):
            prepared = subprocess.run([
                "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                str(ROOT / "tools" / "prepare-pianoteq.ps1"),
                "-Destination", str(Path(directory_name) / "Pianoteq93.prefs"),
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if prepared.returncode:
            raise RuntimeError("Cannot prepare our private factory-reference preferences")
        xml = ET.parse(private)
        setup = xml.find('.//*[@name="midi-setup"]/midi-setup')
        if setup is None or setup.get("listen-all") != "0" or len(setup):
            raise RuntimeError("Private reference still has native MIDI subscriptions")
        # Remove device names in the private copy as well as asking the CLI for a clean setup.
        for name in ("audio-setup", "audio-setup-prev"):
            device = xml.find(f'.//*[@name="{name}"]/DEVICESETUP')
            if device is not None:
                device.clear()
        with private_directory(private.parent):
            xml.write("Pianoteq93.prefs", encoding="utf-8", xml_declaration=True)
        if not STANDALONE:
            raise RuntimeError("Pianoteq standalone not found; set OIDO_PIANOTEQ_EXE")
        process = subprocess.Popen([
            STANDALONE,
            "--headless", "--quiet", "--no-audio-prefs",
            "--prefs", str(private), "--prefs-read-only", "--preset", PRESET,
            "--serve", f"127.0.0.1:{port}", "--do-not-block-screensaver",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.perf_counter() + 20
        # Ownership check before any RPC: never adopt a foreign process on a raced port.
        while True:
            if process.poll() is not None or time.perf_counter() > deadline:
                raise RuntimeError("Our factory reference did not start")
            check = subprocess.run([
                "powershell", "-NoProfile", "-Command",
                f"$c=Get-NetTCPConnection -LocalPort {port} -State Listen -ErrorAction SilentlyContinue; "
                f"if($c -and @($c | Where-Object OwningProcess -ne {process.pid}).Count -eq 0)"
                " { exit 0 } else { exit 1 }",
            ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if check.returncode == 0:
                break
            time.sleep(0.1)
        info = rpc("getInfo")[0]
        if info.get("current_preset", {}).get("name") != PRESET or info.get("modified") is not False:
            raise RuntimeError("Our factory reference is not original/unmodified Warm")
        parameters = rpc("getParameters")
        reference_audio = rpc("getAudioDeviceInfo")
        if (not isinstance(reference_audio, dict) or reference_audio.get("status") != "stopped" or
                reference_audio.get("audio_output_device_name") or
                reference_audio.get("buffer_size") not in ("", 0, None)):
            description = {key: reference_audio.get(key) for key in (
                "device_type", "audio_output_device_name", "status", "buffer_size"
            )} if isinstance(reference_audio, dict) else {}
            raise RuntimeError("Factory reference audio-device check failed: " + json.dumps(description))
        return parameters, {
            "referenceClosedBeforeOutput": True, "referenceSentMidiCommands": False,
            "referencePrivatePreferences": True, "referenceNativeMidiDisabled": True,
            "referenceReportedNoAudioDevice": True,
            "referenceAudioStatus": "stopped", "referenceOutputNameEmpty": True,
            "referenceBufferSizeEmpty": True,
        }
    finally:
        if process is not None:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=15)
        if private.parent.exists():
            with private_directory(private.parent):
                for filename in ("Pianoteq93.prefs", "Pianoteq93.prefs.tmp"):
                    Path(filename).unlink(missing_ok=True)
            private.parent.rmdir()


def factory_plugin(*, use_snapshot=True):
    """Restore a verified full private state, or retain the original bootstrap gate."""
    started = time.perf_counter()
    snapshot = read_snapshot() if use_snapshot else None
    if snapshot is None:
        parameters, reference_facts = factory_reference()
    try:
        if not PLUGIN:
            raise RuntimeError("Pianoteq VST3 not found; set OIDO_PIANOTEQ_VST3")
        plugin = load_plugin(PLUGIN, initialization_timeout=20)
        if snapshot is None:
            if not plugin.is_instrument or not exact_preset_in_state(plugin):
                raise RuntimeError("Instrument/preset verification failed; no output opened")
            comparison = compare_factory_parameters(plugin, parameters)
        else:
            state, metadata = snapshot
            comparison = restore_verified_state(plugin, state, metadata)
        return plugin, {
            "plugin": plugin.name, "version": plugin.version,
            "preset": PRESET,
            "loadSeconds": time.perf_counter() - started,
            "reportedPluginLatencySamples": plugin.reported_latency_samples,
            "soundParametersWrittenByHost": 0,
            "factorySource": ("Private cross-instance verified complete VST raw_state" if snapshot else
                              "Our private read-only standalone --preset Warm; getInfo.modified=false"),
            "requiresOriginalWarmNativeDefault": snapshot is None,
            "factoryPrivateSnapshot": snapshot is not None,
            **(reference_facts if snapshot is None else {}),
            "exactWarmNameInVstState": True,
            **comparison,
        }
    except BaseException:
        if "plugin" in locals():
            del plugin
        raise


def ir_latency(source, target):
    if source == target:
        return 0
    supported = {44100, 48000, 88200, 96000, 176400, 192000}
    if source not in supported or target not in supported:
        raise ValueError(f"Conversión de {source} a {target} Hz sin validar. Elige un filtro nativo.")
    return 32 * math.ceil(target / 48000)


def resample_ir(kernel, source, target):
    """Same zero-extended, phase-indexed FIR as public/js/ir-resample.js, outside the audio callback."""
    delay = ir_latency(source, target)
    if not delay:
        return kernel
    cutoff, divisor = min(source, target), math.gcd(source, target)
    radius = math.ceil(delay * source / target)
    offsets = np.arange(-radius, radius+1)
    numerator = np.arange(0, target, divisor, dtype=np.int64)[:, None] - offsets * target
    u = numerator / (delay * source)
    window = np.where(np.abs(u) <= 1, np.i0(8.6 * np.sqrt(np.maximum(0, 1-u*u))) / np.i0(8.6), 0)
    weights = (cutoff/target) * np.sinc(numerator * cutoff / (target*source)) * window
    length = math.ceil((len(kernel)-1)*target/source)+1+2*delay
    result = np.empty((length, kernel.shape[1]), dtype=np.float32)
    padded = np.pad(kernel, ((2*radius+2, 2*radius+2), (0, 0)))
    # Bound temporary storage even for a ten-second stereo correction.
    for start in range(0, length, 1024):
        frames = np.arange(start, min(start+1024, length), dtype=np.int64)
        base, remainder = np.divmod((frames-delay)*source, target)
        samples = padded[base[:, None] + offsets + 2*radius + 2]
        result[start:start+1024] = np.einsum("ij,ijk->ik", weights[remainder//divisor], samples,
                                             dtype=np.float64)
    if not np.isfinite(result).all():
        raise ValueError("Invalid IR after conversion")
    return result


class ExactConvolver:
    """Compensate JUCE's hidden IR normalisation, then verify the whole impulse."""
    def __init__(self, path=IR, block=128, rate=RATE, key=None):
        data = Path(path).read_bytes()
        if key is not None and (key.get("algorithm") != "fir-kaiser-1" or
                                key.get("hash") != hashlib.sha256(data).hexdigest()):
            raise ValueError("La corrección ha cambiado. Vuelve a seleccionar la salida.")
        kernel, source_rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        if key is not None and (source_rate != key.get("sourceRate") or kernel.shape[1] != key.get("channels")):
            raise ValueError("No coinciden los canales o la frecuencia de la corrección.")
        if rate not in RATES or kernel.shape[1] not in (1, 2) or not np.isfinite(kernel).all():
            raise ValueError("IR must be finite mono/stereo and the output rate 44100 or 48000 Hz")
        if not 8000 <= source_rate <= 192000:
            raise ValueError("IR sample rate is outside 8-192 kHz")
        if not 1 <= len(kernel) <= 10 * source_rate:
            raise ValueError("IR length is outside the experiment's bounds")
        kernel = resample_ir(kernel, source_rate, rate)
        self.rate = rate
        self.delay = ir_latency(source_rate, rate)
        self.dry_tail = np.zeros((2, self.delay), dtype=np.float32)
        if kernel.shape[1] == 1:
            kernel = np.repeat(kernel, 2, axis=1)
        self.block = block
        self.effect = Convolution(np.ascontiguousarray(kernel.T), mix=1.0, sample_rate=rate)
        count = math.ceil((len(kernel) + block) / block) * block
        impulse = np.zeros((2, count), dtype=np.float32)
        impulse[:, 0] = 1
        measured = self.effect(impulse, rate, buffer_size=block, reset=True)
        target = np.zeros_like(measured)
        target[:, :len(kernel)] = kernel.T
        gains = []
        for wanted, actual in zip(target, measured):
            denominator = np.dot(actual.astype("float64"), actual.astype("float64"))
            if denominator <= 1e-12:
                raise RuntimeError("Convolution calibration was silent")
            gains.append(np.dot(wanted.astype("float64"), actual.astype("float64")) / denominator)
        self.gains = np.array(gains, dtype=np.float32)
        error = measured * self.gains[:, None] - target
        self.max_error = float(np.max(np.abs(error)))
        if self.max_error > 2e-6:
            raise RuntimeError("Convolution changed IR shape/delay; refusing approximate correction")
        self.facts = {
            "ir": Path(path).name, "irFrames": len(kernel),
            "rate": rate, "irSourceRate": source_rate, "resampled": source_rate != rate,
            "normalisationCompensation": gains,
            "wholeImpulseMaxError": self.max_error, "impulsePeakIndex": np.argmax(np.abs(kernel), axis=0).tolist(),
            "wetOnly": True, "addedLatencyFrames": self.delay, "algorithm": "fir-kaiser-1",
        }
        self.reset()

    def align_dry(self, audio, needed):
        """Keep bypass time-aligned even when switching in the middle of a note."""
        delay = self.delay
        if not delay:
            return audio.copy() if needed else None
        frames = audio.shape[1]
        dry = None
        if needed:
            dry = np.empty_like(audio)
            dry[:, :delay] = self.dry_tail[:, :frames]
            if frames > delay:
                dry[:, delay:] = audio[:, :-delay]
        if frames >= delay:
            self.dry_tail[:] = audio[:, -delay:]
        else:
            self.dry_tail[:, :-frames] = self.dry_tail[:, frames:]
            self.dry_tail[:, -frames:] = audio
        return dry

    def reset(self):
        self.dry_tail.fill(0)
        self.effect.reset()
        self.effect(np.zeros((2, self.block), dtype=np.float32), self.rate,
                    buffer_size=self.block, reset=False)
        self.effect.reset()

    def process(self, audio):
        result = self.effect(audio, self.rate, buffer_size=self.block, reset=False)
        if result.shape != audio.shape:
            raise RuntimeError("Convolver returned a buffered/short block")
        return result * self.gains[:, None]


def midi_bytes(value):
    """Structural validation only: a well-formed channel-voice message as a tuple."""
    if not isinstance(value, (list, tuple)) or not value or any(type(v) is not int for v in value):
        raise ValueError("midi bytes must be an integer list")
    status = value[0]
    if not 0x80 <= status <= 0xEF:
        raise ValueError("Only channel MIDI is accepted; SysEx/system messages are disabled")
    kind = status & 0xF0
    if len(value) != (2 if kind in (0xC0, 0xD0) else 3) or any(not 0 <= v <= 127 for v in value[1:]):
        raise ValueError("Invalid MIDI message length or data")
    return tuple(value)


def midi_drop_reason(message):
    """None when the instrument may receive it; otherwise a short counter key.

    Unknown or preset-affecting input is dropped and counted, never an engine failure:
    pianos send vendor controllers (e.g. Clavinova CC19) alongside notes."""
    kind = message[0] & 0xF0
    if kind in (0x80, 0x90, 0xA0, 0xD0, 0xE0):
        return None
    if kind == 0xB0:
        return None if message[1] in MUSICAL_CC else f"cc{message[1]}"
    return "program" if kind == 0xC0 else "other"


class Timeline:
    """Sample-clock scheduling and note ownership: stopping a script preserves live keys."""
    MAX_EVENTS = 65536
    def __init__(self, rate=RATE):
        self.rate = rate
        self.frame = 0
        self.paused = False
        self.pause_frame = None
        self.serial = itertools.count()
        self.pending = []
        self.live = collections.Counter()
        self.keys_by_source = {}
        self.pedals = {}
        self.native_sources = set()
        self.script = collections.Counter()
        self.immediate = []
        self.releases = []
        self.sequence = 0
        self.max_events = 8192  # independent bound for the immediate live-MIDI queue

    def _emit(self, message, owner, offset, output):
        """One count per script note, one per live connection owning the key."""
        kind, channel = message[0] & 0xF0, message[0] & 0x0F
        key = channel, message[1]
        if kind == 0x90 and message[2] > 0:
            owner[key] += 1
            output.append((message, offset))
        elif owner[key]:
            owner[key] -= 1
            if not owner[key]:
                del owner[key]
            if not self.live[key] and not self.script[key]:
                output.append(((0x80 | channel, message[1], message[2]), offset))

    def _release_source(self, source, output, channel=None, notes=True, pedals=True):
        if notes:
            held = self.keys_by_source.get(source, set())
            for ch, key in tuple(held):
                if channel is None or channel == ch:
                    self._emit((0x80 | ch, key, 0), self.live, 0, output)
                    held.discard((ch, key))
            if not held:
                self.keys_by_source.pop(source, None)
        if pedals:
            for ch, cc in tuple(self.pedals):
                if (channel is None or channel == ch) and source in self.pedals[ch, cc]:
                    self._pedal(source, ch, cc, 0, output)

    def _pedal(self, source, channel, cc, value, output):
        states = self.pedals.setdefault((channel, cc), {})
        if value:
            states[source] = value
        else:
            states.pop(source, None)
        if not states:
            del self.pedals[channel, cc]
        output.append(((0xB0 | channel, cc, max(states.values(), default=0)), 0))

    def _live(self, message, source, output):
        kind, channel = message[0] & 0xF0, message[0] & 15
        if kind in (0x80, 0x90):
            key = channel, message[1]
            held = self.keys_by_source.setdefault(source, set())
            if kind == 0x90 and message[2]:
                if self.paused:
                    return
                if key in held:  # restrike, one future release
                    output.append((message, 0))
                else:
                    held.add(key)
                    self._emit(message, self.live, 0, output)
            elif key in held:
                held.remove(key)
                self._emit(message, self.live, 0, output)
        elif kind == 0xB0 and message[1] in (120, 121, 123):
            # Translate locally. A channel-wide command to the plugin would
            # also silence other sources, including the scheduled lesson.
            self._release_source(source, output, channel, notes=message[1] != 121, pedals=message[1] != 123)
        elif kind == 0xB0 and message[1] in (64, 66, 67):
            if not self.paused or message[2] < 64:
                self._pedal(source, channel, message[1], message[2], output)
        elif not self.paused:
            output.append((message, 0))

    def midi(self, value):
        if len(self.immediate) >= self.max_events:
            raise ValueError("MIDI queue full")
        message = midi_bytes(value)
        if midi_drop_reason(message) is None or (message[0] & 0xF0 == 0xB0 and message[1] == 121):
            self.immediate.append(message)

    def stop(self):
        self.pending.clear()
        output = []
        for (channel, note), count in list(self.script.items()):
            for _ in range(count):
                self._emit((0x80 | channel, note, 64), self.script, 0, output)
        # Only script note-offs: do not clear live keys or their sustain pedal.
        self.releases.extend(output)
        return self.sequence

    def pause(self):
        if not self.paused:
            self.paused = True
            self.pause_frame = self.frame
        return {"acceptedAtAudioFrame": self.pause_frame, "sequence": self.sequence, "rate": self.rate}

    def resume(self):
        if self.paused:
            elapsed = self.frame - (self.pause_frame if self.pause_frame is not None else self.frame)
            self.pending = [(frame + elapsed, serial, message) for frame, serial, message in self.pending]
            heapq.heapify(self.pending)
            self.paused = False
            self.pause_frame = None
        return {"acceptedAtAudioFrame": self.frame, "sequence": self.sequence, "rate": self.rate}

    @staticmethod
    def prepare(events, rate=RATE):
        if not isinstance(events, list) or len(events) > Timeline.MAX_EVENTS:
            raise ValueError("play.events must be a bounded list")
        validated = []
        for event in events:
            if not isinstance(event, dict):
                raise ValueError("Invalid scheduled event")
            ms = event.get("atMs")
            if type(ms) not in (float, int) or not math.isfinite(ms) or not 0 <= ms <= 7200000:
                raise ValueError("atMs must be finite and between 0 and 7200000")
            message = midi_bytes(event.get("bytes"))
            if message[0] & 0xF0 not in (0x80, 0x90):
                raise ValueError("Scheduled scripts accept only notes; pedals remain live MIDI")
            validated.append((round(ms * rate / 1000), message))
        counts = collections.Counter()
        for _, message in sorted(validated, key=lambda e: e[0]):
            key = message[0] & 0x0F, message[1]
            counts[key] += 1 if message[0] & 0xF0 == 0x90 and message[2] else -1
            if counts[key] < 0:
                raise ValueError("Scheduled note-off has no matching note-on")
        if any(counts.values()):
            raise ValueError("Scheduled notes must have matching note-offs")
        return tuple(validated)

    def play_prepared(self, validated):
        self.stop()
        self.paused = False
        self.pause_frame = None
        self.sequence += 1
        self.pending = [(self.frame + offset, next(self.serial), message) for offset, message in validated]
        heapq.heapify(self.pending)
        return self.sequence

    def play(self, events):
        return self.play_prepared(self.prepare(events, self.rate))

    def block(self, frames):
        output, self.releases = self.releases, []
        immediate, self.immediate = self.immediate, []
        # An invalidation cannot be evicted by musical data. Discard its pending
        # messages and release its already emitted notes, even in a paused block.
        for source in tuple(self.native_sources):
            if not source.valid:
                self._release_source(source, output)
                self.native_sources.discard(source)
        for event in immediate:
            if isinstance(event[0], int):
                self._live(event, None, output)
            else:
                source, message = event
                if source.valid:
                    self.native_sources.add(source)
                    self._live(message, source, output)
        if self.paused:
            self.frame += frames
            return output
        end = self.frame + frames
        while self.pending and self.pending[0][0] < end:
            frame, _, message = heapq.heappop(self.pending)
            self._emit(message, self.script, max(0, frame - self.frame) / self.rate, output)
        self.frame = end
        return output

    def panic(self):
        self.pending.clear()
        self.immediate.clear()
        self.releases.clear()
        self.live.clear()
        self.keys_by_source.clear()
        self.pedals.clear()
        self.native_sources.clear()
        self.script.clear()
