# 逐对方向比较（零花费）：基线图鉴和新版图鉴里「同一对人都有」的上下级 / 主仆 / 师徒，方向变了没有。
#
# 随机抽 20 条量不出方向回退（样本里上下级、主仆太少），所以改成逐对比：
# docs/reports/2026-12-30-atlas-extract-pilot-review.md §1.3、§2.3。约定方向：师→徒、主→仆、上→下。
#
# 用法（Git Bash）：
#   export PYTHONIOENCODING=utf-8
#   python scripts/codex-audit/direction.py <基线 codex.json> <新版 codex.json> [--kinds 上下级,主仆,师徒] [--quiet]
#
# 机械能定的：两边都有的对数；方向一样 / 翻了 / 新版两向都写 / 新版从两向收成单向。
# 机械定不了的：翻了之后哪边才对。脚本按说明（note）里的字眼猜谁是上级（「受…差遣」「听命」「弟子与门主」
# 「甲为乙上级」），每条打印两边的说明和猜的结果；猜不出的标「要人看」。**汇总里的「写反 / 改对」是猜的，
# 数字要对着明细看一眼再用。** 只出现在一边的对没法这样比，不在统计里。
import json
import re
import sys
from collections import defaultdict

KINDS_DEFAULT = ['上下级', '主仆', '师徒']
# 「甲与乙」式说明里的角色，越靠前越高
RANKS = [
    ['掌门', '门主', '帮主', '宗主', '首领', '国王', '王子', '公主', '雇主', '主人', '女主人', '家主', '领主', '师父', '师傅', '老师'],
    ['大堂主', '堂主', '园主', '头目', '长老', '队长'],
]
LOWER_HEAD = re.compile(r'^(受|被|替|听命|效力|效忠|追随|侍奉|服侍|弟子|徒弟|学生|下属|属下|手下|部下|仆|侍女|女仆|护卫|守护护卫|随从)')
UPPER_HEAD = re.compile(r'^(委派|指派|差遣|统领|管辖|雇佣|雇用|以.{1,12}控制|控制|传授|教导|指导|收.{0,6}为徒|主人|雇主)')


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def canon_map(codex):
    """名字 / 独属一人的别名 / 带间隔号全名的头一段 → 条目名。"""
    owner = defaultdict(set)
    for c in codex['characters']:
        forms = {c['name'], re.split('[·・•]', c['name'])[0]}
        forms |= {a['text'] for a in c.get('aliases', []) if len(a['text']) >= 2}
        for f in forms:
            owner[f].add(c['name'])
    return {f: next(iter(names)) for f, names in owner.items() if len(names) == 1}


def rank(role):
    for i, tier in enumerate(RANKS):
        if any(w in role for w in tier):
            return len(RANKS) - i
    return 0


def guess_upper(rel, names):
    """按一条关系的说明猜谁是上级 / 师 / 主：返回 'from' / 'to' / None。names = {规范名: [写法…]}。"""
    note = rel.get('note') or ''
    if not note:
        return None
    frm, to = rel['from'], rel['to']
    f_forms = '|'.join(re.escape(x) for x in names.get(frm, [frm]))
    t_forms = '|'.join(re.escape(x) for x in names.get(to, [to]))
    hi = r'(上级|上司|师[父傅]|老师|主人|雇主|首领|老大|少爷|掌门|门主|堂主)'
    lo = r'(下属|下级|弟子|徒弟|学生|护卫|仆人?|侍女|女仆|手下|随从)'
    if re.search(rf'({t_forms}).{{0,4}}[为是]({f_forms}).{{0,6}}{hi}', note) or re.search(rf'({f_forms}).{{0,4}}[为是]({t_forms}).{{0,8}}{lo}', note):
        return 'to'
    if re.search(rf'({f_forms}).{{0,4}}[为是]({t_forms}).{{0,6}}{hi}', note) or re.search(rf'({t_forms}).{{0,4}}[为是]({f_forms}).{{0,8}}{lo}', note):
        return 'from'
    # 先看「对方称 from 为少爷」：下面那条的主语可以省，不先排掉会把说话的人认反
    if re.search(rf'({t_forms})(称|喊|叫)(其|({f_forms})).{{0,3}}{hi}', note) or re.search(rf'({t_forms})[为向](其|({f_forms}))?(效力|汇报|效忠)', note):
        return 'from'
    if re.search(rf'({f_forms})?(称|喊|叫)({t_forms}|其).{{0,3}}{hi}', note) or re.search(rf'向({t_forms}|其)(汇报|禀报|效忠)', note):
        return 'to'
    m = re.match(r'^(.{1,10})与(.{1,10})$', note)
    if m and rank(m.group(1)) != rank(m.group(2)):
        return 'from' if rank(m.group(1)) > rank(m.group(2)) else 'to'
    if LOWER_HEAD.search(note):
        return 'to'
    if UPPER_HEAD.search(note):
        return 'from'
    return None


def main(argv):
    args = [a for a in argv if not a.startswith('--')]
    kinds = KINDS_DEFAULT
    for i, a in enumerate(argv):
        if a == '--kinds':
            kinds = argv[i + 1].split(',')
            args = [x for x in args if x != argv[i + 1]]
    quiet = '--quiet' in argv
    base, new = load(args[0]), load(args[1])
    cb, cn = canon_map(base), canon_map(new)
    # 两边的条目名可能不一样（同一个人，一边叫全名一边叫短名）：新版的名字先按新版归一，再按基线归一
    to_base = lambda n: cb.get(cn.get(n, n), cb.get(n, cn.get(n, n)))
    names = defaultdict(list)
    for codex in (base, new):
        for c in codex['characters']:
            key = to_base(c['name'])
            names[key] += [c['name'], re.split('[·・•]', c['name'])[0]] + [a['text'] for a in c.get('aliases', []) if len(a['text']) >= 2]

    def pairs(codex, kind):
        d = defaultdict(list)
        for r in codex['relations']:
            if r['kind'] != kind:
                continue
            rr = dict(r, **{'from': to_base(r['from']), 'to': to_base(r['to'])})
            if rr['from'] != rr['to']:
                d[frozenset((rr['from'], rr['to']))].append(rr)
        return d

    show = lambda rels: '；'.join(f"{r['from']}→{r['to']}（{r.get('note') or ''}）@{r['idx']}" for r in rels)
    print('| 类别 | 基线 / 新版对数 | 两边都有 | 方向一样 | 新版写反（猜） | 新版两向都写 | 新版改对（猜） | 要人看 |')
    print('|---|---|---|---|---|---|---|---|')
    detail = []
    for kind in kinds:
        A, B = pairs(base, kind), pairs(new, kind)
        both = [k for k in A if k in B]
        n = dict(same=0, wrong=0, two=0, fixed=0, ask=0)
        for k in both:
            da, db = {r['from'] for r in A[k]}, {r['from'] for r in B[k]}
            if da == db:
                n['same'] += 1  # 两边都两向的也算在这里：新版没变
                continue
            votes = {u for u in (r[g] for r in A[k] + B[k] for g in [guess_upper(r, names)] if g)}
            upper = next(iter(votes)) if len(votes) == 1 else None
            if len(db) == 2:
                tag = 'two'
            elif upper is None:
                tag = 'ask'
            else:
                tag = 'fixed' if db == {upper} else 'wrong'
            n[tag] += 1
            label = {'two': '新版两向都写', 'ask': '要人看', 'fixed': '新版改对（猜）', 'wrong': '新版写反（猜）'}[tag]
            detail.append(f"[{kind}] {label}｜猜上级 / 师 / 主：{upper or '猜不出'}\n    基线：{show(A[k])}\n    新版：{show(B[k])}")
        print(f"| {kind} | {len(A)} / {len(B)} | {len(both)} | {n['same']} | {n['wrong']} | {n['two']} | {n['fixed']} | {n['ask']} |")
    if not quiet and detail:
        print('\n方向不一样的对（对着说明看一眼猜得对不对）：')
        print('\n'.join(detail))


if __name__ == '__main__':
    main(sys.argv[1:])
