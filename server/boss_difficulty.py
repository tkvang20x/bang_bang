"""Admin-selected boss difficulty: how smart and how mobile bosses are.

Two independent settings: the World Boss and the PvE (campaign) bosses. Four
levels; `normal` reproduces the authored behaviour exactly. A level only
changes decisions and pacing (reaction time, sight, speed, attack/skill
cadence, telegraph length, aim prediction, route and target choice). HP,
armor and damage stay as authored. The level is frozen into each run when it
starts (arena.pk['world_boss']['difficulty'] / arena.pk['boss_difficulty']),
so a change applies from the next run and a resumed run keeps its own level.
PvE bosses are the source NPC templates flagged nAIType=1.
"""
from functools import lru_cache
import json
import math
import threading
import time

import storage

KEY = 'world_boss'
PVE = 'pve'
BOSSES = {KEY: 'Boss thế giới', PVE: 'Boss phụ bản PvE'}
DEFAULT = 'normal'

# speed:    movement multiplier (boss and its minions)
# notice:   ms between perception/decision passes (lower = reacts faster)
# sight:    (boss, minion) perception radius
# attack:   (boss, minion) basic-attack cooldown ms
# cycle:    ms between special skills
# telegraph: multiplier on every warning delay before a special lands
# weak:     ms of the armor-break window after every fifth special
# lead:     0..1 aim prediction along the target's current movement
# hunt:     0..1 chance a patrol branch is picked toward the target
# focus:    target choice: 'nearest' or 'weakest' (lowest HP fraction)
# quake_near: how many of the five quake marks land around the target
LEVELS = {
    'easy': dict(label='Dễ', speed=.8, notice=400, sight=(1500, 450), attack=(2600, 1900), cycle=10000,
                 telegraph=1.5, weak=6500, lead=0, hunt=0, focus='nearest', quake_near=1,
                 summary='Phản ứng chậm, đi chậm, tung chiêu thưa và báo trước lâu, nhắm vào chỗ bạn đang đứng.'),
    'normal': dict(label='Trung bình', speed=1, notice=200, sight=(2000, 600), attack=(2000, 1500), cycle=8000,
                   telegraph=1, weak=5000, lead=0, hunt=0, focus='nearest', quake_near=1,
                   summary='Hành vi gốc của boss.'),
    'hard': dict(label='Khó', speed=1.2, notice=150, sight=(2200, 800), attack=(1700, 1300), cycle=6500,
                 telegraph=.75, weak=4000, lead=.6, hunt=.7, focus='nearest', quake_near=3,
                 summary='Đi nhanh hơn, đuổi theo người chơi, đoán hướng di chuyển khi bắn, chiêu dày và báo trước ngắn.'),
    'nightmare': dict(label='Ác mộng', speed=1.4, notice=100, sight=(2600, 1000), attack=(1400, 1100), cycle=5000,
                      telegraph=.6, weak=3000, lead=1, hunt=1, focus='weakest', quake_near=5,
                      summary='Rất nhanh, luôn săn mục tiêu yếu máu nhất, đoán chính xác hướng né, chiêu liên tục, ít sơ hở.'),
}
ORDER = tuple(LEVELS)

# PvE bosses (each chapter keeps its own controller; these only scale it):
# speed: movement multiplier; notice: multiplier on perception/planning
# intervals; sight: perception radius (authored 600); attack: multiplier on
# the weapon cooldown; lead: 0..1 aim prediction; telegraph/cycle: multipliers
# on special-attack warning time and interval.
PVE_LEVELS = {
    'easy': dict(speed=.8, notice=2, sight=450, attack=1.3, lead=0, telegraph=1.5, cycle=1.3,
                 summary='Boss phụ bản phản ứng chậm, đi chậm, bắn thưa, nhìn gần, nhắm vào chỗ bạn đang đứng.'),
    'normal': dict(speed=1, notice=1, sight=600, attack=1, lead=0, telegraph=1, cycle=1,
                   summary='Hành vi gốc của từng boss phụ bản.'),
    'hard': dict(speed=1.2, notice=.75, sight=750, attack=.85, lead=.6, telegraph=.75, cycle=.85,
                 summary='Đi nhanh, phản ứng nhanh, nhìn xa hơn, bắn dày hơn và đoán hướng di chuyển khi bắn.'),
    'nightmare': dict(speed=1.4, notice=.5, sight=900, attack=.7, lead=1, telegraph=.6, cycle=.7,
                      summary='Rất nhanh, gần như phản ứng tức thì, bắn liên tục, đoán chính xác hướng né, chiêu lớn báo trước rất ngắn.'),
}
_lock = threading.Lock()
_level = None


class DifficultyError(ValueError):
    pass


def initialize():
    with storage.connection(write=True) as db:
        db.execute('CREATE TABLE IF NOT EXISTS boss_difficulty_v1 ('
                   'boss TEXT PRIMARY KEY,level TEXT NOT NULL,updated_at INTEGER NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS boss_difficulty_log_v1 ('
                   'id INTEGER PRIMARY KEY AUTOINCREMENT,boss TEXT NOT NULL,'
                   'before TEXT NOT NULL,after TEXT NOT NULL,changed_at INTEGER NOT NULL)')
    reload()


def reload():
    global _level
    levels = {boss: DEFAULT for boss in BOSSES}
    try:
        with storage.connection() as db:
            for boss, level in db.execute('SELECT boss,level FROM boss_difficulty_v1'):
                if boss in BOSSES and level in LEVELS:
                    levels[boss] = level
    except Exception:  # Table absent in isolated tests: authored behaviour.
        pass
    with _lock:
        _level = levels
    return levels


def current(boss=KEY):
    levels = _level if _level is not None else reload()
    return levels.get(boss, DEFAULT)


def params(level):
    """Parameters of a frozen level; unknown/missing (old saves) -> normal."""
    return LEVELS.get(level) or LEVELS[DEFAULT]


def of(arena):
    wb = getattr(arena, 'pk', None) and arena.pk.get('world_boss')
    return params(wb.get('difficulty') if wb else None)


# ---------------------------------------------------------------- PvE bosses
def pve_params(level):
    return PVE_LEVELS.get(level) or PVE_LEVELS[DEFAULT]


@lru_cache(maxsize=None)
def _is_boss_template(template):
    from combat_data import table_row
    try:
        return table_row('AINpcTemplate_table.xml', nTemplateId=template).get('nAIType') == '1'
    except Exception:
        return False


def pve_boss(actor):
    """Frozen PvE level params for a hostile campaign boss, else None."""
    info = actor.info
    if (not info.get('pve_npc') or info.get('world_boss_npc') or info.get('pve_hostage')
            or info.get('pve_trap') or info.get('map_object')):
        return None
    arena = actor.arena
    pk = getattr(arena, 'pk', None)
    player = getattr(arena, 'player', None)
    if not pk or player is None or actor.camp == player.camp:
        return None
    if not _is_boss_template(info.get('npc_template')):
        return None
    return pve_params(pk.get('boss_difficulty'))


def pve_scale(actor, key, base):
    """base scaled by a boss's level factor; exactly `base` when not a boss/normal."""
    level = pve_boss(actor)
    if level is None or level[key] == 1:
        return base
    return max(1, round(base*level[key]))


def pve_sight(actor, base):
    level = pve_boss(actor)
    return base if level is None else level['sight']


def pve_aim(actor, start, dest, target, now):
    """Predicted aim for a boss weapon, or dest unchanged (normal/easy/no data)."""
    level = pve_boss(actor)
    if level is None or not level['lead'] or target is None or not target.alive:
        return dest
    motion = target.motion
    if not motion or motion[3] <= now or math.dist(dest, target.position_at(now)) > 120:
        return dest
    from combat_data import table_row
    try:
        row = table_row('SkillTemplate_table.xml', nId=actor.shot_skill)
        speed = int(row['iFlyRange'])*1000/max(1, int(row['iLifeTime']))
    except Exception:
        return dest
    if speed <= 0:
        return dest
    flight = math.dist(start, dest)*1000/speed
    predicted = target.position_at(now + round(min(1500, flight)*level['lead']))
    if predicted == dest or math.dist(start, predicted) > max(1, actor.pve_fire_range):
        return dest
    from pve_tactics import weapon_line
    return predicted if weapon_line(actor, start, predicted, now) else dest


# ---------------------------------------------------------------------- admin
def _cards(boss):
    if boss == PVE:
        return [dict(key=k, label=LEVELS[k]['label'], summary=v['summary'], speed=v['speed'],
                     notice=round(200*v['notice']), sight=v['sight'], attack=v['attack'],
                     lead=v['lead'], telegraph=v['telegraph'], cycle=v['cycle']) for k, v in PVE_LEVELS.items()]
    return [dict(key=k, label=v['label'], summary=v['summary'], speed=v['speed'],
                 notice=v['notice'], cycle=v['cycle'], telegraph=v['telegraph'],
                 lead=v['lead'], hunt=v['hunt'], focus=v['focus']) for k, v in LEVELS.items()]


def listing(db):
    stored = {b: (l, t) for b, l, t in db.execute('SELECT boss,level,updated_at FROM boss_difficulty_v1')}
    changes = [dict(boss=b, label=BOSSES.get(b, b), before=x, after=y, changed_at=t) for b, x, y, t in db.execute(
        'SELECT boss,before,after,changed_at FROM boss_difficulty_log_v1 ORDER BY id DESC LIMIT 30')]
    bosses = []
    for boss, label in BOSSES.items():
        level, updated = stored.get(boss, (DEFAULT, None))
        bosses.append(dict(key=boss, label=label, level=level if level in LEVELS else DEFAULT,
                           updated_at=updated, levels=_cards(boss)))
    return dict(bosses=bosses, changes=changes)


def save(db, body):
    if (not isinstance(body, dict) or set(body) != {'boss', 'level'} or body['boss'] not in BOSSES
            or body['level'] not in LEVELS):
        raise DifficultyError('Mức độ khó không hợp lệ.')
    boss, level, now = body['boss'], body['level'], int(time.time())
    db.execute('BEGIN IMMEDIATE')
    try:
        row = db.execute('SELECT level FROM boss_difficulty_v1 WHERE boss=?', (boss,)).fetchone()
        before = row[0] if row else DEFAULT
        if before != level:
            db.execute('INSERT INTO boss_difficulty_v1(boss,level,updated_at) VALUES (?,?,?) '
                       'ON CONFLICT(boss) DO UPDATE SET level=excluded.level,updated_at=excluded.updated_at',
                       (boss, level, now))
            db.execute('INSERT INTO boss_difficulty_log_v1(boss,before,after,changed_at) VALUES (?,?,?,?)',
                       (boss, before, level, now))
        db.commit()
    except BaseException:
        db.rollback()
        raise
    reload()
    return listing(db)


if __name__ == '__main__':  # pragma: no cover - manual inspection
    print(json.dumps({k: {x: y for x, y in v.items() if x != 'summary'} for k, v in LEVELS.items()}, ensure_ascii=False))
