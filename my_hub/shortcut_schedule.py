"""Parse numeric five-field cron schedules for Hub shortcuts."""
import re
from zoneinfo import ZoneInfo

from .agent_api import ApiError

EASTERN = ZoneInfo("America/New_York")
LIMITS = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 7))
PART = re.compile(r"(\*|[0-9]{1,2}(?:-[0-9]{1,2})?)(?:/([0-9]{1,2}))?")


def parse(expression):
    if not isinstance(expression, str) or len(expression) > 160:
        raise ApiError(400, "Use a five-field numeric cron expression of up to 160 characters.")
    fields = expression.split()
    if len(fields) != 5:
        raise ApiError(400, "Cron needs five fields: minute, hour, day of month, month, weekday.")
    values = []
    for field, (minimum, maximum) in zip(fields, LIMITS):
        selected = set()
        for part in field.split(","):
            match = PART.fullmatch(part)
            if not match:
                raise ApiError(400, "Use numeric cron values, lists, ranges, or steps.")
            span, interval = match.groups()
            if span == "*":
                start, end = minimum, maximum
            else:
                left, separator, right = span.partition("-")
                start = int(left)
                end = int(right) if separator else maximum if interval else start
            step = int(interval) if interval else 1
            if not minimum <= start <= end <= maximum or step < 1:
                raise ApiError(400, "Cron value, range, or step is out of bounds.")
            selected.update(range(start, end + 1, step))
        values.append(selected)
    if 7 in values[4]:
        values[4].discard(7)
        values[4].add(0)
    return values, fields[2].startswith("*"), fields[4].startswith("*")


def validate(schedule):
    if schedule is None:
        return
    if (not isinstance(schedule, dict) or set(schedule) != {"cron", "enabled"}
            or type(schedule["enabled"]) is not bool):
        raise ApiError(400, "Supply schedule as null or an object with cron and boolean enabled.")
    parse(schedule["cron"])


def due(schedule, instant):
    validate(schedule)
    if schedule is None or not schedule["enabled"]:
        return False
    local = instant.astimezone(EASTERN)
    if local.fold:
        return False
    (minutes, hours, days, months, weekdays), any_day, any_weekday = parse(schedule["cron"])
    day = local.day in days
    weekday = (local.weekday() + 1) % 7 in weekdays
    calendar_match = day and weekday if any_day or any_weekday else day or weekday
    return local.minute in minutes and local.hour in hours and local.month in months and calendar_match
