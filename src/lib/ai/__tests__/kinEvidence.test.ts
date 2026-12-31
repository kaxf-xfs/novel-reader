import { checkEvidence, checkIdentity, nameForms, summaryLines, type EvidenceInput } from '../kinEvidence';

const SUMMARY = [
  '- 出场人物：艾伦（菲利普长子）、保罗（艾伦称“叔父”）、鲁迪乌斯、罗尔兹。',
  '- 保罗与塞妮丝是夫妻，鲁迪乌斯是两人的儿子；保罗想起家中妻孩后精神一振。',
  '- 希尔达称父亲大人执意如此；绍罗斯点头。',
  '- 基列奴说艾伦也是艾莉丝的远房堂兄。',
  '- 索玛尔太太（矮小的年轻妇人，索玛尔之母）质问保罗。',
  '- 艾伦成为保罗一家的“家人”。',
  '- 路克爱慕艾莉丝，被当面拒绝。',
  '- 菲利普·伯雷亚斯·格雷拉特与艾莉丝同乘马车。',
].join('\n');
const lines = summaryLines([SUMMARY]);

function check(p: Partial<EvidenceInput> & { from: string; to: string; evidence: unknown }) {
  return checkEvidence({
    kind: p.kind ?? '亲属', note: p.note, evidence: p.evidence,
    fromForms: p.fromForms ?? nameForms(p.from, []), toForms: p.toForms ?? nameForms(p.to, []), lines,
  });
}

describe('checkEvidence：亲属 / 夫妻 / 恋人要有小结原句当出处', () => {
  it('原句在小结里、两个人都在、字眼对得上：收', () => {
    expect(check({ from: '菲利普', to: '艾伦', note: '父亲', evidence: '艾伦（菲利普长子）' })).toBe('ok');
    expect(check({ from: '保罗', to: '塞妮丝', kind: '夫妻', evidence: '保罗与塞妮丝是夫妻' })).toBe('ok');
    expect(check({ from: '路克', to: '艾莉丝', kind: '恋人', note: '单方面爱慕', evidence: '路克爱慕艾莉丝' })).toBe('ok');
  });

  it('空白、引号、半角标点不一样不算改字', () => {
    expect(check({ from: '保罗', to: '艾伦', note: '叔父', evidence: ' 保罗(艾伦称"叔父") ' })).toBe('ok');
    // 抄半句时把原文的「；」收成了「。」
    expect(check({ from: '保罗', to: '塞妮丝', kind: '夫妻', evidence: '保罗与塞妮丝是夫妻，鲁迪乌斯是两人的儿子。' })).toBe('ok');
  });

  it('没给出处、编的、拼的：不收', () => {
    expect(check({ from: '保罗', to: '艾伦', note: '父亲', evidence: undefined })).toBe('no-evidence');
    expect(check({ from: '保罗', to: '艾伦', note: '父亲', evidence: '' })).toBe('no-evidence');
    expect(check({ from: '保罗', to: '艾伦', note: '父亲', evidence: '保罗是艾伦的父亲' })).toBe('not-in-summary');
    // 两条要点各抄半句拼在一起
    expect(check({ from: '保罗', to: '艾伦', note: '父亲', evidence: '保罗与塞妮丝是夫妻艾伦成为保罗一家的家人' })).toBe('not-in-summary');
  });

  it('把整条长要点抄过来：不收（两个名字凑巧同框）', () => {
    const long = `- 甲是乙的父亲${'，两人一路同行'.repeat(20)}。`;
    expect(checkEvidence({ kind: '亲属', note: '父亲', evidence: long, fromForms: ['甲甲'], toForms: ['乙乙'], lines: summaryLines([long]) })).toBe('too-long');
  });

  it('原句里少一个人：不收', () => {
    expect(check({ from: '保罗', to: '鲁迪乌斯', note: '父亲', evidence: '保罗想起家中妻孩后精神一振' })).toBe('name-missing');
  });

  it('名字互相包含（索玛尔太太 / 索玛尔）：两个都写着才算', () => {
    expect(check({ from: '索玛尔太太', to: '索玛尔', note: '母亲', evidence: '索玛尔太太（矮小的年轻妇人，索玛尔之母）' })).toBe('ok');
    expect(check({ from: '索玛尔太太', to: '索玛尔', note: '母亲', evidence: '索玛尔太太（矮小的年轻妇人' })).toBe('name-missing');
  });

  it('一个人的别名是另一个人全名的一部分：不能拿对方的全名顶数', () => {
    const allen = nameForms('艾伦', ['伯雷亚斯·格雷拉特']);
    const philip = nameForms('菲利普·伯雷亚斯·格雷拉特', []);
    expect(
      check({ from: '菲利普·伯雷亚斯·格雷拉特', to: '艾伦', note: '父亲', fromForms: philip, toForms: allen, evidence: '菲利普·伯雷亚斯·格雷拉特与艾莉丝同乘马车' }),
    ).toBe('name-missing');
    expect(philip).toContain('菲利普'); // 带间隔号的全名，头一段也算这个人的写法
  });

  it('称呼不是关系：「叔父」「父亲大人」不算「父」，被当成家人不算亲属', () => {
    expect(check({ from: '保罗', to: '艾伦', note: '父亲', evidence: '保罗（艾伦称“叔父”）' })).toBe('no-cue');
    expect(check({ from: '绍罗斯', to: '希尔达', note: '父亲', evidence: '希尔达称父亲大人执意如此；绍罗斯点头' })).toBe('no-cue');
    expect(check({ from: '艾伦', to: '保罗', note: '被保罗一家视为家人', evidence: '艾伦成为保罗一家的“家人”' })).toBe('no-cue');
  });

  it('字眼要和这一层关系对得上：堂兄不是亲兄弟，长子不是兄弟', () => {
    expect(check({ from: '艾伦', to: '艾莉丝', note: '哥哥', evidence: '艾伦也是艾莉丝的远房堂兄' })).toBe('no-cue');
    expect(check({ from: '艾伦', to: '艾莉丝', note: '远房堂兄', evidence: '艾伦也是艾莉丝的远房堂兄' })).toBe('ok');
    expect(check({ from: '艾伦', to: '菲利普', note: '兄弟', evidence: '艾伦（菲利普长子）' })).toBe('no-cue');
    expect(check({ from: '保罗', to: '塞妮丝', kind: '夫妻', evidence: '艾伦成为保罗一家的“家人”', toForms: ['艾伦'] })).toBe('no-cue');
  });

  it('姓氏、头衔里的字不算字眼（伯雷亚斯的「伯」、姑娘的「姑」）', () => {
    const l = summaryLines(['- 甲甲把伯雷亚斯家的姑娘乙乙带回。']);
    expect(checkEvidence({ kind: '亲属', note: '叔父', evidence: '甲甲把伯雷亚斯家的姑娘乙乙带回', fromForms: ['甲甲'], toForms: ['乙乙'], lines: l })).toBe('no-cue');
  });
});

describe('checkEvidence：名字本身就是亲属称谓（凡人的「三叔」「大哥」）', () => {
  const l = summaryLines(['- 韩立的三叔因触犯帮规本有性命之忧。', '- 厉师兄与韩立同行。', '- 石坚与其双修伴侣绿云同来。']);
  const forms = (n: string, a: string[] = []) => nameForms(n, a);
  it('字眼在名字上：算数', () => {
    expect(checkEvidence({ kind: '亲属', note: '叔父', evidence: '韩立的三叔因触犯帮规本有性命之忧', fromForms: forms('三叔'), toForms: forms('韩立'), lines: l })).toBe('ok');
  });
  it('「某师兄」这种称呼式的名字不算亲属字眼', () => {
    expect(checkEvidence({ kind: '亲属', note: '哥哥', evidence: '厉师兄与韩立同行', fromForms: forms('厉师兄'), toForms: forms('韩立'), lines: l })).toBe('no-cue');
  });
  it('「名字 + 称呼」的别名不算（艾伦哥）', () => {
    const l2 = summaryLines(['- 希露菲喊了一声艾伦哥。']);
    expect(checkEvidence({ kind: '亲属', note: '哥哥', evidence: '希露菲喊了一声艾伦哥', fromForms: forms('艾伦', ['艾伦哥']), toForms: forms('希露菲'), lines: l2 })).toBe('no-cue');
  });
  it('双修伴侣算夫妻的字眼', () => {
    expect(checkEvidence({ kind: '夫妻', note: '双修伴侣', evidence: '石坚与其双修伴侣绿云', fromForms: forms('石坚'), toForms: forms('绿云'), lines: l })).toBe('ok');
  });
  it('身份同理：「韩立的三叔」找得到出处', () => {
    expect(checkIdentity('韩立的三叔', forms('三叔'), [forms('韩立')], l)).toBe('韩立的三叔');
  });
});

describe('checkIdentity：身份里点了别人名字的亲属说法也要有出处', () => {
  const forms = (n: string, a: string[] = []) => nameForms(n, a);
  const others = (...names: string[]) => names.map((n) => forms(n));

  it('小结里有一句同时写着两个人、带同一层字眼：留', () => {
    expect(checkIdentity('菲利普长子', forms('艾伦'), others('菲利普', '保罗'), lines)).toBe('菲利普长子');
    expect(checkIdentity('保罗之妻', forms('塞妮丝'), others('保罗'), lines)).toBe('保罗之妻');
  });

  it('找不到出处：去掉这一段，别的留着；整条都没了给空串', () => {
    // 「出场人物：艾伦（菲利普长子）、保罗（艾伦称叔父）」按顿号拆开看，保罗那一段里没有「父」
    expect(checkIdentity('艾伦之父', forms('保罗'), others('艾伦', '菲利普'), lines)).toBe('');
    expect(checkIdentity('下级骑士，艾伦之父', forms('保罗'), others('艾伦'), lines)).toBe('下级骑士');
    expect(checkIdentity('艾伦的兄长', forms('詹姆士'), others('艾伦'), lines)).toBe('');
  });

  it('没点别人名字、或者不是亲属说法：原样留着', () => {
    expect(checkIdentity('伯雷亚斯家长子', forms('艾伦'), others('菲利普'), lines)).toBe('伯雷亚斯家长子');
    expect(checkIdentity('菲利普的护卫', forms('基列奴'), others('菲利普'), lines)).toBe('菲利普的护卫');
    expect(checkIdentity('孤儿，父母双亡', forms('甲甲'), others('菲利普'), lines)).toBe('孤儿，父母双亡');
  });
});
