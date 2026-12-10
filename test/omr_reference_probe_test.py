import unittest
from xml.etree import ElementTree as ET

from omr_reference_probe import compare


def score(parts):
    part_list = ''.join(
        f'<score-part id="{part_id}"><part-name>{name}</part-name></score-part>'
        for part_id, name, _ in parts
    )
    body = ''.join(
        f'<part id="{part_id}">{measures}</part>'
        for part_id, _, measures in parts
    )
    return ET.fromstring(f'<score-partwise><part-list>{part_list}</part-list>{body}</score-partwise>')


def note(pitch, octave, staff=1):
    return (
        f'<note><pitch><step>{pitch}</step><octave>{octave}</octave></pitch><duration>1</duration>'
        f'<voice>1</voice><staff>{staff}</staff></note>'
    )


def measure(notes, number=1, staves=1):
    return (
        f'<measure number="{number}"><attributes><divisions>1</divisions><staves>{staves}</staves>'
        '<time><beats>4</beats><beat-type>4</beat-type></time></attributes>'
        + '<backup><duration>1</duration></backup>'.join(notes)
        + '</measure>'
    )


class CompareMultiPartTests(unittest.TestCase):
    def test_compares_separate_reference_parts_with_grand_staff_output(self):
        reference = score([
            ('P1', 'Piano treble', measure([note('C', 4)])),
            ('P2', 'Piano bass', measure([note('C', 3)])),
        ])
        recognized = score([
            ('P1', 'Piano', measure([note('C', 4, 1), note('C', 3, 2)], staves=2)),
        ])

        report = compare(reference, recognized)

        self.assertEqual(report['notes'], [2, 2, 2])
        self.assertEqual(report['exact_bars'], 1)

    def test_unmatched_bars_remain_in_metric_denominators(self):
        reference = score([('P1', 'Piano', measure([note('C', 4)], 1) + measure([note('D', 4)], 2))])
        recognized = score([('P1', 'Piano', measure([note('C', 4)]))])

        report = compare(reference, recognized)

        self.assertEqual(report['bars'], [2, 1])
        self.assertEqual(report['notes'], [1, 2, 1])


if __name__ == '__main__':
    unittest.main()
