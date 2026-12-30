import json,sys,re,collections
O='D:/Games/ai-writer/tmp/codex-audit-out/'
GEN=re.compile(r'^(少年|少女|老师|叙述者|马夫|大哥|胖子|.{0,3}(男子|女子|老者|汉子|青年|大汉|修士|弟子|头目|管事|小厮|侍从|女婢|盗贼|女仆)|神秘.*)$')
def m(d):
    cx=json.load(open(O+d+'/codex.json',encoding='utf-8'))
    ch=cx['characters']; rel=cx['relations']; names={c['name'] for c in ch}
    k=collections.Counter(r['kind'] for r in rel)
    dup=0
    ns=sorted(names,key=len)
    for i,a in enumerate(ns):
        if len(a)>=2 and any(a!=b and a in b for b in ns[i+1:]): dup+=1
    try: u=json.load(open(O+d+'/usage.json',encoding='utf-8'))
    except Exception: u={}
    print(f"{d:16s} 人物{len(ch):4d} 设定{len(cx['terms']):4d} 关系{len(rel):5d} kind种{len(k):4d} 自环{sum(r['from']==r['to'] for r in rel):3d} 悬空{sum(r['from'] not in names or r['to'] not in names for r in rel):3d} 别名>8的人{sum(len(c['aliases'])>8 for c in ch):2d} 泛称人物{sum(bool(GEN.match(c['name'])) for c in ch):3d} 名字互为子串{dup:3d} 敌对类{sum(any(x in r['kind'] for x in ['敌','仇','对立']) for r in rel):3d}")
    return cx
for d in sys.argv[1:]: m(d)
