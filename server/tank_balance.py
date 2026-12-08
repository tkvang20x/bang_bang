"""Admin-tunable per-tank damage multipliers (basic attack / skills).

1.00 means the authored damage. A row exists only for tanks an operator has
changed; resetting to 1.00/1.00 deletes it. The table is cached in memory and
replaced atomically on save, so damage() never touches the database.
"""
from decimal import Decimal as D, InvalidOperation
import json
import threading
import time

import storage

MIN, MAX, STEP = D('0.10'), D('5.00'), D('0.01')
ONE = D('1')
_lock = threading.Lock()
_table = None  # {tank_id: (basic, skill)}


class BalanceError(ValueError):
    pass


def initialize():
    with storage.connection(write=True) as db:
        db.execute('CREATE TABLE IF NOT EXISTS tank_damage_balance_v1 ('
                   'tank_id INTEGER PRIMARY KEY,basic TEXT NOT NULL,skill TEXT NOT NULL,updated_at INTEGER NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS tank_damage_balance_log_v1 ('
                   'id INTEGER PRIMARY KEY AUTOINCREMENT,tank_id INTEGER NOT NULL,'
                   'before_json TEXT NOT NULL,after_json TEXT NOT NULL,changed_at INTEGER NOT NULL)')
    reload()


def reload():
    global _table
    table = {}
    try:
        with storage.connection() as db:
            for tank_id, basic, skill in db.execute('SELECT tank_id,basic,skill FROM tank_damage_balance_v1'):
                table[int(tank_id)] = (D(basic), D(skill))
    except Exception:  # Table absent in isolated tests: authored damage.
        table = {}
    with _lock:
        _table = table
    return table


def multiplier(tank_id, basic):
    table = _table if _table is not None else reload()
    row = table.get(tank_id)
    if row is None:
        return ONE
    return row[0] if basic else row[1]


def _value(raw, label):
    if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
        raise BalanceError(f'Hệ số {label} không hợp lệ.')
    try:
        value = D(str(raw).strip().replace(',', '.')).quantize(STEP)
    except InvalidOperation as exc:
        raise BalanceError(f'Hệ số {label} không hợp lệ.') from exc
    if not value.is_finite() or not MIN <= value <= MAX:
        raise BalanceError(f'Hệ số {label} phải từ {MIN} đến {MAX}.')
    return value


def _tanks():
    from bot_setup import AI_TANKS
    return AI_TANKS


def _row(tank_id, name, entry, updated_at=None):
    basic, skill = entry if entry else (ONE, ONE)
    return dict(id=tank_id, name=name, basic=str(basic.quantize(STEP)), skill=str(skill.quantize(STEP)),
                changed=entry is not None, updated_at=updated_at)


def listing(db):
    stamps = {int(t): int(u) for t, u in db.execute('SELECT tank_id,updated_at FROM tank_damage_balance_v1')}
    table = _table if _table is not None else reload()
    rows = [_row(tank_id, name, table.get(tank_id), stamps.get(tank_id))
            for tank_id, name in _tanks().items() if tank_id not in storage.DEFERRED_TANKS]
    rows.sort(key=lambda r: r['name'].casefold())
    names = _tanks()
    changes = [dict(tank_id=t, name=names.get(t, str(t)), before=json.loads(b), after=json.loads(a), changed_at=c)
               for t, b, a, c in db.execute('SELECT tank_id,before_json,after_json,changed_at '
                                            'FROM tank_damage_balance_log_v1 ORDER BY id DESC LIMIT 30')]
    return dict(rows=rows, changes=changes, min=str(MIN), max=str(MAX))


def save(db, body):
    if not isinstance(body, dict) or set(body) != {'tank_id', 'basic', 'skill'}:
        raise BalanceError('Nội dung chỉnh damage không hợp lệ.')
    tank_id = body['tank_id']
    names = _tanks()
    if type(tank_id) is not int or tank_id not in names or tank_id in storage.DEFERRED_TANKS:
        raise BalanceError('Không có tank này.')
    basic, skill = _value(body['basic'], 'đánh thường'), _value(body['skill'], 'chiêu')
    now = int(time.time())
    db.execute('BEGIN IMMEDIATE')
    try:
        old = db.execute('SELECT basic,skill FROM tank_damage_balance_v1 WHERE tank_id=?', (tank_id,)).fetchone()
        before = dict(basic=old[0] if old else '1.00', skill=old[1] if old else '1.00')
        after = dict(basic=str(basic), skill=str(skill))
        if before != after:
            if basic == ONE and skill == ONE:
                db.execute('DELETE FROM tank_damage_balance_v1 WHERE tank_id=?', (tank_id,))
            else:
                db.execute('INSERT INTO tank_damage_balance_v1(tank_id,basic,skill,updated_at) VALUES (?,?,?,?) '
                           'ON CONFLICT(tank_id) DO UPDATE SET basic=excluded.basic,skill=excluded.skill,'
                           'updated_at=excluded.updated_at', (tank_id, after['basic'], after['skill'], now))
            db.execute('INSERT INTO tank_damage_balance_log_v1(tank_id,before_json,after_json,changed_at) '
                       'VALUES (?,?,?,?)', (tank_id, json.dumps(before), json.dumps(after), now))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    reload()
    changed = not (basic == ONE and skill == ONE)
    return _row(tank_id, names[tank_id], (basic, skill) if changed else None, now if changed else None)


# ---------------------------------------------------------------------------
# Admin stat overrides (HP, attack, armour, speed ...).
#
# An operator types the value a tank should have at its top level (REF_LEVEL).
# Every other level keeps the authored curve: the stat is scaled by
# override/base_at_REF_LEVEL (or shifted by the difference when the authored
# reference is 0). Strengthening bonuses are still added on top afterwards.
# Applied in combat_data.tank_stats, so every battle mode and bot sees it from
# the next battle; a battle already running keeps the stats it started with.
# ---------------------------------------------------------------------------
REF_LEVEL = 6
STATS = (
    # key, label, min, max
    ('iHp', 'Máu', 1, 2_000_000),
    ('iAttack', 'Tấn công', 0, 200_000),
    ('iEgAtk', 'Tấn công năng lượng', 0, 200_000),
    ('iArmor', 'Giáp', 0, 200_000),
    ('iEgArmor', 'Kháng năng lượng', 0, 200_000),
    ('iCentesis', 'Xuyên giáp', 0, 200_000),
    ('iEgCtsis', 'Xuyên kháng', 0, 200_000),
    ('iSpeed', 'Tốc độ chạy', 10, 2_000),
    ('iFireInterv', 'Thời gian giữa 2 phát bắn (ms)', 50, 20_000),
    ('nFireRange', 'Tầm bắn', 24, 5_000),
)
STAT_KEYS = tuple(s[0] for s in STATS)
_stat_lock = threading.Lock()
_stat_table = None  # {tank_id: {stat: int}}


def initialize_stats():
    with storage.connection(write=True) as db:
        db.execute('CREATE TABLE IF NOT EXISTS tank_stat_override_v1 ('
                   'tank_id INTEGER NOT NULL,stat TEXT NOT NULL,value INTEGER NOT NULL,updated_at INTEGER NOT NULL,'
                   'PRIMARY KEY(tank_id,stat))')
        db.execute('CREATE TABLE IF NOT EXISTS tank_stat_override_log_v1 ('
                   'id INTEGER PRIMARY KEY AUTOINCREMENT,tank_id INTEGER NOT NULL,'
                   'before_json TEXT NOT NULL,after_json TEXT NOT NULL,changed_at INTEGER NOT NULL)')
    reload_stats()


def reload_stats():
    global _stat_table
    table = {}
    try:
        with storage.connection() as db:
            for tank_id, stat, value in db.execute('SELECT tank_id,stat,value FROM tank_stat_override_v1'):
                if stat in STAT_KEYS:
                    table.setdefault(int(tank_id), {})[stat] = int(value)
    except Exception:  # Table absent in isolated tests: authored stats.
        table = {}
    with _stat_lock:
        _stat_table = table
    return table


def _reference(tank_id):
    from combat_data import table_row
    return table_row('TankUpTemplate_table.xml', nTankId=tank_id, nLevel=REF_LEVEL)


def apply_stat_overrides(tank_id, stats):
    """Mutates a fresh TankUpTemplate row copy in place (before strengthening)."""
    table = _stat_table if _stat_table is not None else reload_stats()
    overrides = table.get(tank_id)
    if not overrides:
        return stats
    try:
        reference = _reference(tank_id)
    except ValueError:
        return stats
    for stat, target in overrides.items():
        current, base = int(stats.get(stat, 0) or 0), int(reference.get(stat, 0) or 0)
        if base > 0:
            value = (D(current) * D(target) / D(base)).to_integral_value()
        else:
            value = D(current + target - base)
        low, high = next((lo, hi) for key, _, lo, hi in STATS if key == stat)
        stats[stat] = str(int(min(max(value, D(low)), D(high))))
    return stats


def _stat_row(tank_id, name, overrides, updated_at=None):
    try:
        reference = _reference(tank_id)
    except ValueError:
        reference = {}
    base = {key: int(reference.get(key, 0) or 0) for key in STAT_KEYS}
    return dict(id=tank_id, name=name, base=base, override=dict(overrides or {}),
                changed=bool(overrides), updated_at=updated_at)


def stat_listing(db):
    stamps = {int(t): int(u) for t, u in db.execute(
        'SELECT tank_id,MAX(updated_at) FROM tank_stat_override_v1 GROUP BY tank_id')}
    table = _stat_table if _stat_table is not None else reload_stats()
    names = _tanks()
    rows = [_stat_row(tank_id, name, table.get(tank_id), stamps.get(tank_id))
            for tank_id, name in names.items() if tank_id not in storage.DEFERRED_TANKS]
    rows.sort(key=lambda r: r['name'].casefold())
    changes = [dict(tank_id=t, name=names.get(t, str(t)), before=json.loads(b), after=json.loads(a), changed_at=c)
               for t, b, a, c in db.execute('SELECT tank_id,before_json,after_json,changed_at '
                                            'FROM tank_stat_override_log_v1 ORDER BY id DESC LIMIT 30')]
    return dict(rows=rows, changes=changes, level=REF_LEVEL,
                stats=[dict(key=k, label=l, min=lo, max=hi) for k, l, lo, hi in STATS])


def save_stats(db, body):
    """body = {tank_id, stats: {stat: int | None}}; None (or the authored value) clears it."""
    if not isinstance(body, dict) or set(body) != {'tank_id', 'stats'} or not isinstance(body['stats'], dict):
        raise BalanceError('Nội dung chỉnh chỉ số không hợp lệ.')
    tank_id = body['tank_id']
    names = _tanks()
    if type(tank_id) is not int or tank_id not in names or tank_id in storage.DEFERRED_TANKS:
        raise BalanceError('Không có tank này.')
    try:
        reference = _reference(tank_id)
    except ValueError as exc:
        raise BalanceError('Tank này không có bảng chỉ số cấp tối đa.') from exc
    limits = {key: (label, lo, hi) for key, label, lo, hi in STATS}
    wanted = {}
    for stat, raw in body['stats'].items():
        if stat not in limits:
            raise BalanceError(f'Chỉ số {stat} không hỗ trợ.')
        label, lo, hi = limits[stat]
        if raw is None:
            wanted[stat] = None
            continue
        if isinstance(raw, bool) or not isinstance(raw, (int, str)):
            raise BalanceError(f'{label} không hợp lệ.')
        try:
            value = int(str(raw).strip())
        except ValueError as exc:
            raise BalanceError(f'{label} phải là số nguyên.') from exc
        if not lo <= value <= hi:
            raise BalanceError(f'{label} phải từ {lo} đến {hi}.')
        wanted[stat] = None if value == int(reference.get(stat, 0) or 0) else value
    now = int(time.time())
    db.execute('BEGIN IMMEDIATE')
    try:
        before = {s: int(v) for s, v in db.execute(
            'SELECT stat,value FROM tank_stat_override_v1 WHERE tank_id=?', (tank_id,))}
        after = dict(before)
        for stat, value in wanted.items():
            if value is None:
                after.pop(stat, None)
            else:
                after[stat] = value
        if before != after:
            db.execute('DELETE FROM tank_stat_override_v1 WHERE tank_id=?', (tank_id,))
            db.executemany('INSERT INTO tank_stat_override_v1(tank_id,stat,value,updated_at) VALUES (?,?,?,?)',
                           [(tank_id, s, v, now) for s, v in sorted(after.items())])
            db.execute('INSERT INTO tank_stat_override_log_v1(tank_id,before_json,after_json,changed_at) '
                       'VALUES (?,?,?,?)', (tank_id, json.dumps(before), json.dumps(after), now))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    reload_stats()
    return _stat_row(tank_id, names[tank_id], after, now if after else None)
