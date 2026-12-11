import asyncio
import unittest

from tools.analysis import DateMathInput, NowInput, current_datetime, date_math


class DateToolTests(unittest.TestCase):
    def test_days_between(self):
        r = asyncio.run(date_math(None, DateMathInput(start='2026-12-11', end='2027-03-08')))
        self.assertEqual(r.data['days'], 87)

    def test_add_days(self):
        r = asyncio.run(date_math(None, DateMathInput(start='2026-12-11', add_days=7)))
        self.assertEqual(r.data, {'date': '2026-12-18', 'weekday': 'Friday'})

    def test_needs_exactly_one_operation(self):
        with self.assertRaises(ValueError):
            DateMathInput(start='2026-12-11')

    def test_now_with_timezone(self):
        r = asyncio.run(current_datetime(None, NowInput(timezone='Europe/Lisbon')))
        self.assertIn('Europe/Lisbon', r.data['timezone'])
        with self.assertRaises(ValueError):
            asyncio.run(current_datetime(None, NowInput(timezone='Mars/Base')))


if __name__ == '__main__':
    unittest.main()
