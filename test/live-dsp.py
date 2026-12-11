"""Focused hardware-independent checks for the new live DSP/scheduler."""
import importlib.util
import hashlib
from pathlib import Path
import unittest
import sys
from types import SimpleNamespace
from unittest.mock import patch
import uuid
import tempfile

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("live_core", ROOT / "tools" / "live-core.py")
core = importlib.util.module_from_spec(spec)
spec.loader.exec_module(core)


class LiveTests(unittest.TestCase):
    def test_corrupt_private_snapshot_refuses_default_fallback(self):
        directory = ROOT / "test" / "out" / ("live-state-fixture-" + uuid.uuid4().hex)
        state = b"non-sensitive fake state"
        metadata = {
            "schema": 1, "plugin": "Fake", "version": "1", "preset": core.PRESET,
            "stateBytes": len(state), "stateSha256": hashlib.sha256(state).hexdigest(),
            "referenceModified": False, "sameInstanceVerified": True, "secondInstanceVerified": True,
            "factoryParameters": [{"name": str(i), "normalized_value": 0.5} for i in range(215)],
            "nativeParameters": [{"name": "Fake", "normalized_value": 0.5}],
        }
        try:
            with patch.object(core, "SNAPSHOT_DIRECTORY", directory), patch.object(
                    core, "restrict_private_directory"):
                saved = core.write_snapshot(state, metadata)
                self.assertEqual(core.read_snapshot()[0], state)
                with core.private_directory(directory):
                    Path(saved["stateFile"]).write_bytes(state + b"corrupted")
                with patch.object(core, "load_plugin") as load:
                    with self.assertRaises(RuntimeError):
                        core.factory_plugin()
                    load.assert_not_called()
                with core.private_directory(directory):
                    Path(core.SNAPSHOT_METADATA).write_text("{broken", encoding="utf-8")
                with self.assertRaises(RuntimeError):
                    core.read_snapshot()
                core.write_snapshot(state, metadata)
                self.assertEqual(core.read_snapshot()[0], state)
        finally:
            if directory.exists():
                for path in directory.iterdir():
                    path.unlink()
                directory.rmdir()

    def test_restoration_checks_parameters_outside_the_factory_reference(self):
        state = b"fake native state"
        parameters = [SimpleNamespace(name="Dynamics", raw_value=0.7),
                      SimpleNamespace(name="MidiController", raw_value=0.9)]

        class FakePlugin:
            name, version, is_instrument = "Fake", "1", True
            _parameters = parameters

            @property
            def raw_state(self):
                return state

            @raw_state.setter
            def raw_state(self, value):
                parameters[0].raw_value = 0.5

            def reset(self):
                pass

        metadata = {
            "plugin": "Fake", "version": "1", "stateSha256": hashlib.sha256(state).hexdigest(),
            "factoryParameters": [{"name": "Dynamics", "normalized_value": 0.5}],
            "nativeParameters": [{"name": "Dynamics", "normalized_value": 0.5},
                                 {"name": "MidiController", "normalized_value": 0.1}],
        }
        with patch.object(core, "exact_preset_in_state", return_value=True):
            with self.assertRaises(RuntimeError):
                core.restore_verified_state(FakePlugin(), state, metadata)

    def test_factory_gate_rejects_a_changed_sound_parameter(self):
        plugin = SimpleNamespace(_parameters=[SimpleNamespace(name="Dynamics", raw_value=0.5)])
        result = core.compare_factory_parameters(plugin, [{"name": "Dynamics", "normalized_value": 0.5}])
        self.assertEqual(result["maximumNormalizedFactoryDifference"], 0)
        with self.assertRaises(RuntimeError):
            core.compare_factory_parameters(plugin, [{"name": "Dynamics", "normalized_value": 0.6}])

    def test_full_ir_preserved_across_small_blocks(self):
        convolution = core.ExactConvolver(block=128)
        kernel, _ = sf.read(core.IR, dtype="float32")
        blocks = []
        for offset in range(0, len(kernel) + 128, 128):
            x = np.zeros((2, 128), dtype=np.float32)
            if not offset:
                x[:, 0] = 1
            blocks.append(convolution.process(x))
        actual = np.concatenate(blocks, axis=1).T
        np.testing.assert_allclose(actual[:len(kernel)], kernel, atol=2e-6, rtol=0)
        self.assertLess(float(np.max(np.abs(actual[len(kernel):]))), 2e-6)

    def test_uploaded_mono_ir_outside_project_keeps_its_exact_scale(self):
        with tempfile.TemporaryDirectory(prefix="oido-live-ir-") as directory:
            path = Path(directory) / "custom.wav"
            kernel = np.array([0.5, 0.25, -0.125, 0.0625], dtype=np.float32)
            sf.write(path, kernel, core.RATE, subtype="FLOAT")
            convolution = core.ExactConvolver(path=path, block=128)
            impulse = np.zeros((2, 128), dtype=np.float32)
            impulse[:, 0] = 1
            actual = convolution.process(impulse)
            np.testing.assert_allclose(actual[:, :len(kernel)], np.tile(kernel, (2, 1)), atol=2e-6, rtol=0)
            self.assertLess(float(np.max(np.abs(actual[:, len(kernel):]))), 2e-6)

    def test_stop_releases_script_but_not_live(self):
        timeline = core.Timeline()
        timeline.midi([0x90, 60, 72])
        timeline.play([{"atMs": 0, "bytes": [0x90, 60, 90]},
                       {"atMs": 100, "bytes": [0x80, 60, 64]}])
        timeline.block(128)
        timeline.stop()
        self.assertEqual(timeline.block(128), [])
        timeline.midi([0x80, 60, 64])
        self.assertEqual(timeline.block(128)[0][0], (0x80, 60, 64))
        self.assertFalse(timeline.pending)

    def test_duplicate_live_attack_retriggers_but_one_release_cannot_leave_a_stuck_key(self):
        timeline = core.Timeline()
        timeline.midi([0x90, 60, 72])
        timeline.midi([0x90, 60, 96])
        timeline.midi([0x80, 60, 0])
        self.assertEqual(timeline.block(128), [
            ((0x90, 60, 72), 0), ((0x90, 60, 96), 0), ((0x80, 60, 0), 0)])
        self.assertFalse(timeline.live)

    def test_stop_script_only_sends_note_off(self):
        timeline = core.Timeline()
        timeline.play([{"atMs": 0, "bytes": [0x90, 48, 72]},
                       {"atMs": 100, "bytes": [0x80, 48, 64]}])
        timeline.block(128)
        timeline.stop()
        self.assertEqual(timeline.block(128), [((0x80, 48, 64), 0)])

    def test_pause_freezes_script_notes_and_shifts_pending_events_without_restriking(self):
        timeline = core.Timeline(rate=1000)
        timeline.play([{"atMs": 0, "bytes": [0x90, 60, 72]},
                       {"atMs": 500, "bytes": [0x80, 60, 64]},
                       {"atMs": 800, "bytes": [0x90, 62, 72]},
                       {"atMs": 1000, "bytes": [0x80, 62, 64]}])
        self.assertEqual(timeline.block(100), [((0x90, 60, 72), 0)])
        paused = timeline.pause()
        self.assertEqual(paused["acceptedAtAudioFrame"], 100)
        for _ in range(3):
            self.assertEqual(timeline.block(100), [])
        self.assertTrue(timeline.paused)
        self.assertEqual(timeline.pause()["acceptedAtAudioFrame"], 100, "repeated pause requests do not move the musical cursor")
        self.assertEqual(timeline.script[(0, 60)], 1, "the held voice remains inside the frozen plugin state")
        self.assertEqual(sorted(frame for frame, _, _ in timeline.pending), [500, 800, 1000])
        resumed = timeline.resume()
        self.assertEqual(resumed["acceptedAtAudioFrame"], 400)
        self.assertFalse(timeline.paused)
        self.assertEqual(sorted(frame for frame, _, _ in timeline.pending), [800, 1100, 1300])
        self.assertEqual(timeline.block(400), [])
        self.assertEqual(timeline.block(1), [((0x80, 60, 64), 0)])
        self.assertFalse(timeline.script)

    def test_paused_live_input_drops_new_attacks_but_applies_key_releases_and_damper(self):
        timeline = core.Timeline(rate=1000)
        timeline.midi([0x90, 60, 90])
        self.assertEqual(timeline.block(10), [((0x90, 60, 90), 0)])
        timeline.pause()
        timeline.midi([0x90, 62, 90])
        timeline.midi([0x80, 60, 0])
        timeline.midi([0xB0, 64, 127])
        self.assertEqual(timeline.block(10), [((0x80, 60, 0), 0), ((0xB0, 64, 127), 0)])
        self.assertFalse(timeline.live)
        timeline.resume()
        self.assertEqual(timeline.block(10), [])

    def test_live_callback_mutes_and_freezes_the_plugin_without_stopping_or_retriggering_its_voice(self):
        spec = importlib.util.spec_from_file_location("live_host", ROOT / "tools" / "live-host.py")
        live_host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(live_host)

        class Plugin:
            def __init__(self):
                self.calls = 0
                self.messages = []

            def __call__(self, messages, duration, sample_rate, buffer_size, reset):
                self.calls += 1
                self.messages.extend(messages)
                return np.full((2, buffer_size), 0.25, dtype=np.float32)

        host = live_host.Host.__new__(live_host.Host)
        plugin = Plugin()
        host.core, host.np = core, np
        host.sd = SimpleNamespace(CallbackAbort=RuntimeError)
        host.plugin, host.convolver, host.native, host.error = plugin, None, None, None
        host.rate, host.timeline = core.RATE, core.Timeline(core.RATE)
        host.commands = live_host.queue.Queue()
        host.config, host.muted = {"gain": 1.0}, False
        host.gain = host.target_gain = 1.0
        host.ceiling = 1.0
        host.measurements = {key: [] for key in ("instrumentMs", "convolutionMs", "callbackMs", "intervalMs", "dacLeadMs")}
        host.frames_seen, host.flags = live_host.collections.Counter(), live_host.collections.Counter()
        host.first_callback = host.last_callback = None
        host.callbacks = host.output_underflows = host.deadline_exceeded = host.clipped_samples = host.last_frames = 0
        host.maximum_callback_ms = host.raw_peak = host.corrected_peak = host.output_peak = host.last_peak = 0.0
        host.timeline.play([{"atMs": 0, "bytes": [0x90, 60, 90]}, {"atMs": 1000, "bytes": [0x80, 60, 64]}])
        timing = SimpleNamespace(outputBufferDacTime=0, currentTime=0)
        out = np.zeros((64, 2), dtype=np.float32)
        host.callback(out, 64, timing, None)
        self.assertEqual(sum(m[0] & 0xF0 == 0x90 for m, _ in plugin.messages), 1)

        for operation in ("pause", "resume"):
            done = live_host.threading.Event()
            host.commands.put({"op": operation, "request": {}, "done": done})
            host.callback(out, 64, timing, None)
            self.assertTrue(done.is_set())
            if operation == "pause":
                self.assertTrue(host.timeline.paused)
                self.assertTrue(host.muted)
                self.assertEqual(plugin.calls, 1)
                np.testing.assert_array_equal(out, np.zeros_like(out))
                for _ in range(10):
                    host.callback(out, 64, timing, None)
                    np.testing.assert_array_equal(out, np.zeros_like(out))
                self.assertEqual(plugin.calls, 1, "the instrument state is frozen while paused")
                self.assertEqual(sum(m[0] & 0xF0 == 0x90 for m, _ in plugin.messages), 1)
            else:
                self.assertFalse(host.timeline.paused)
                self.assertFalse(host.muted)
                self.assertEqual(plugin.calls, 2)

    def test_invalid_replacement_does_not_cancel_valid_sequence(self):
        timeline = core.Timeline()
        timeline.play([{"atMs": 10, "bytes": [0x90, 60, 72]},
                       {"atMs": 100, "bytes": [0x80, 60, 64]}])
        before = list(timeline.pending)
        with self.assertRaises(ValueError):
            timeline.play([{"atMs": float("nan"), "bytes": [0x90, 60, 72]}])
        self.assertEqual(timeline.pending, before)

    def test_long_score_capacity_and_time_horizon_match_the_shared_audio_validator(self):
        events = [{"atMs": i * 100, "bytes": [0x90 if i % 2 == 0 else 0x80, 60, 72]}
                  for i in range(65536)]
        timeline = core.Timeline()
        timeline.play(events)
        self.assertEqual(len(timeline.pending), 65536)
        self.assertEqual(timeline.max_events, 8192)  # a larger script must not loosen live input backpressure
        for invalid in (events + [events[-1]], [{"atMs": 7200001, "bytes": [0x90, 60, 72]}]):
            with self.assertRaises(ValueError):
                timeline.play(invalid)
            self.assertEqual(len(timeline.pending), 65536)

    def test_sample_clock_boundaries_and_panic(self):
        timeline = core.Timeline()
        timeline.play([{"atMs": 128 / core.RATE * 1000, "bytes": [0x90, 60, 72]},
                       {"atMs": 256 / core.RATE * 1000, "bytes": [0x80, 60, 64]}])
        self.assertFalse(timeline.block(128))
        self.assertEqual(timeline.block(128), [((0x90, 60, 72), 0)])
        timeline.midi([0xB0, 64, 127])
        timeline.panic()
        self.assertEqual(timeline.block(128), [])
        self.assertFalse(timeline.live or timeline.script or timeline.pending)

    def test_structural_errors_raise_but_unknown_controllers_are_dropped_not_fatal(self):
        for message in ([0x90, 60, 128], [0x90, True, 72], [0x90, 60], [0xF0, 1, 2], []):
            with self.assertRaises(ValueError):
                core.midi_bytes(message)
        # Regression: a Clavinova sends CC88 (high-resolution velocity) and CC19 with notes. Any ValueError here
        # used to fail /api/live/midi and drop the whole live engine to browser samples.
        timeline = core.Timeline()
        stream = [[0xB0, 88, 12], [0x90, 60, 72], [0xB0, 19, 0], [0xB0, 64, 127], [0xC0, 1], [0xB0, 7, 127],
                  [0xB0, 67, 127], [0x80, 60, 0]]
        for message in stream:
            timeline.midi(message)
        self.assertEqual(timeline.immediate, [(0xB0, 88, 12), (0x90, 60, 72), (0xB0, 64, 127), (0xB0, 67, 127), (0x80, 60, 0)])
        self.assertEqual([core.midi_drop_reason(tuple(m)) for m in ([0xB0, 19, 0], [0xC0, 1], [0xB0, 7, 127])],
                         ["cc19", "program", "cc7"])

    def test_live_gain_ramps_over_one_block_and_full_scale_overloads_are_counted(self):
        spec = importlib.util.spec_from_file_location("live_host", ROOT / "tools" / "live-host.py")
        live_host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(live_host)
        for bad in (-0.1, 4.01, float("nan"), True, "1"):
            with self.assertRaises(ValueError):
                live_host.check_gain(bad)
        self.assertEqual(live_host.check_gain(4), 4)

        class Plugin:
            def __call__(self, messages, duration, sample_rate, buffer_size, reset):
                return np.full((2, buffer_size), 0.5, dtype=np.float32)

        host = live_host.Host.__new__(live_host.Host)
        host.core, host.np = core, np
        host.sd = SimpleNamespace(CallbackAbort=RuntimeError)
        host.plugin, host.convolver, host.native, host.error = Plugin(), None, None, None
        host.rate, host.timeline = core.RATE, core.Timeline(core.RATE)
        host.commands = live_host.queue.Queue()
        host.config, host.muted = {"gain": 1.0}, False
        host.gain = host.target_gain = 1.0
        host.ceiling = 1.0
        host.measurements = {k: [] for k in ("instrumentMs", "convolutionMs", "callbackMs", "intervalMs", "dacLeadMs")}
        host.frames_seen, host.flags = live_host.collections.Counter(), live_host.collections.Counter()
        host.first_callback = host.last_callback = None
        host.callbacks = host.output_underflows = host.deadline_exceeded = host.clipped_samples = host.last_frames = 0
        host.maximum_callback_ms = host.raw_peak = host.corrected_peak = host.output_peak = host.last_peak = 0.0
        timing = SimpleNamespace(outputBufferDacTime=0, currentTime=0)
        out = np.zeros((64, 2), dtype=np.float32)
        host.callback(out, 64, timing, None)
        np.testing.assert_allclose(out, 0.5)
        done = live_host.threading.Event()
        host.commands.put({"op": "gain", "gain": 3.0, "request": {}, "done": done})
        host.callback(out, 64, timing, None)
        self.assertTrue(done.is_set())
        ramp = out[:, 0]
        self.assertAlmostEqual(float(ramp[0]), 0.5)  # starts at the old gain: no step
        self.assertTrue(np.all(np.diff(ramp) >= 0) and ramp[1] > ramp[0])
        self.assertEqual(host.config["gain"], 3.0)
        host.callback(out, 64, timing, None)
        np.testing.assert_allclose(out, 1.0)  # 0.5 × 3 = 1.5 → held at the full-scale safety net…
        overloaded = int(np.count_nonzero(0.5 * np.linspace(1, 3, 64, endpoint=False) > 1.0))
        self.assertEqual(host.clipped_samples, overloaded * 2 + 128)  # …and every sample is counted
        self.assertEqual(host.error, None)

    def test_correction_bypass_crossfades_without_reopening_and_keeps_the_convolver_running(self):
        spec = importlib.util.spec_from_file_location("live_host", ROOT / "tools" / "live-host.py")
        live_host = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(live_host)

        class Plugin:
            def __call__(self, messages, duration, sample_rate, buffer_size, reset):
                return np.full((2, buffer_size), 0.5, dtype=np.float32)

        class HalfConvolver:
            calls = 0

            def process(self, audio):
                HalfConvolver.calls += 1
                return audio * 0.5

        host = live_host.Host.__new__(live_host.Host)
        host.core, host.np = core, np
        host.sd = SimpleNamespace(CallbackAbort=RuntimeError)
        host.plugin, host.convolver, host.native, host.error = Plugin(), HalfConvolver(), None, None
        host.rate, host.timeline = core.RATE, core.Timeline(core.RATE)
        host.commands = live_host.queue.Queue()
        host.config, host.muted = {"gain": 1.0}, False
        host.gain = host.target_gain = 1.0
        host.target_bypass, host.bypass_mix = False, 0.0
        host.ceiling = 1.0
        host.measurements = {k: [] for k in ("instrumentMs", "convolutionMs", "callbackMs", "intervalMs", "dacLeadMs")}
        host.frames_seen, host.flags = live_host.collections.Counter(), live_host.collections.Counter()
        host.first_callback = host.last_callback = None
        host.callbacks = host.output_underflows = host.deadline_exceeded = host.clipped_samples = host.last_frames = 0
        host.maximum_callback_ms = host.raw_peak = host.corrected_peak = host.output_peak = host.last_peak = 0.0
        host.stream = SimpleNamespace(active=True)
        timing = SimpleNamespace(outputBufferDacTime=0, currentTime=0)
        out = np.zeros((64, 2), dtype=np.float32)
        with self.assertRaises(ValueError):
            host.submit("bypass", {"bypass": 1})
        host.callback(out, 64, timing, None)
        np.testing.assert_allclose(out, 0.25)
        done = live_host.threading.Event()
        host.commands.put({"op": "bypass", "bypass": True, "request": {}, "done": done})
        fade = []
        for _ in range(12):  # 10 ms at 44.1 kHz ≈ 7 blocks of 64
            host.callback(out, 64, timing, None)
            fade.extend(out[:, 0].tolist())
        self.assertTrue(done.is_set())
        self.assertAlmostEqual(fade[0], 0.25)  # starts at the corrected level: no step
        self.assertTrue(np.all(np.diff(fade) >= -1e-7))
        self.assertAlmostEqual(fade[-1], 0.5)  # ends at the uncorrected level
        self.assertGreater(sum(1 for v in fade if 0.25 < v < 0.5), 64)  # spread over more than one block
        self.assertEqual(HalfConvolver.calls, 13)  # the convolution kept running while bypassed
        host.commands.put({"op": "bypass", "bypass": False, "request": {}, "done": live_host.threading.Event()})
        for _ in range(12):
            host.callback(out, 64, timing, None)
        np.testing.assert_allclose(out, 0.25)
        self.assertEqual(host.error, None)

    def test_rejects_unbalanced_notes(self):
        with self.assertRaises(ValueError):
            core.Timeline().play([{"atMs": 0, "bytes": [0x90, 60, 72]}])


if __name__ == "__main__":
    unittest.main()
