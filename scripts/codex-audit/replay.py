import json,re,sys,collections
b=sys.argv[1]
O=f'D:/Games/ai-writer/tmp/codex-audit-out/{b}/'
calls=json.load(open(O+'codex-calls.json',encoding='utf-8'))
sums={s['summary']:s['idx'] for s in json.load(open(O+'summaries.json',encoding='utf-8')) if s['level']==0}
ex=[c for c in calls if c['kind']=='extract']
def idxs(c):
    u=c['messages'][1]['content']
    out=[]
    for s,i in sums.items():
        if s[:60] in u: out.append(i)
    return sorted(out)
norm=lambda s:s.strip().lower()
parts=[]
trunc_tokens=0
for c in ex:
    ii=idxs(c)
    if c['finishReason']=='length':
        if len(ii)>1: continue
    try: j=json.loads(c['content'])
    except Exception:
        parts.append((max(ii),ii,None)); continue
    parts.append((max(ii),ii,j))
# 只保留叶子：被二分的父块（length 且多项）已跳过
parts.sort(key=lambda x:x[0])
dropped=[p[1] for p in parts if p[2] is None]
print('叶子块',len(parts),'其中解析失败丢弃',len(dropped),'涉及章',sum(len(d) for d in dropped), dropped[:30])
chars=[] # {name, aliases:set}
events=[]
for mx,ii,j in parts:
    if not j: continue
    for rc in j.get('characters') or []:
        if not isinstance(rc,dict) or not isinstance(rc.get('name'),str) or not rc['name'].strip(): continue
        name=rc['name'].strip(); al=[a.strip() for a in (rc.get('aliases') or []) if isinstance(a,str) and a.strip()]
        keys={norm(x) for x in [name]+al}
        hit=None
        for c in chars:
            if norm(c['name']) in keys or any(norm(a) in keys for a in c['aliases']): hit=c;break
        if hit is None:
            chars.append({'name':name,'aliases':list(al)}); continue
        # how matched
        by_name = norm(hit['name'])==norm(name)
        if not by_name:
            via=[k for k in keys if k==norm(hit['name']) or k in {norm(a) for a in hit['aliases']}]
            events.append((mx,hit['name'],name,via,al))
        for a in al+([name] if not by_name else []):
            if norm(a) not in {norm(x) for x in hit['aliases']} and norm(a)!=norm(hit['name']): hit['aliases'].append(a)
print('人物',len(chars),'；靠别名并入（进来的名字≠条目名）的次数',len(events))
for e in events: print(f"  @{e[0]} 「{e[2]}」并入「{e[1]}」 经由 {e[3]}  带来别名 {e[4][:8]}")
