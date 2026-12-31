import { kinTerm, kinTermOf } from '../kinTerm';

describe('kinTerm：亲属说明 → 亲属词', () => {
  it('补充说明不算：只看「，」「（」前的头一段', () => {
    expect(kinTerm('父子')).toBe('父子');
    expect(kinTerm('父子，表面不认亲')).toBe('父子');
    expect(kinTerm('父子，詹姆士欲杀艾伦')).toBe('父子');
    expect(kinTerm('母子（尚未相认）')).toBe('母子');
    expect(kinTerm('母子(刚相认)')).toBe('母子');
    expect(kinTerm('兄弟，已断绝关系')).toBe('兄弟');
    expect(kinTerm(' 父子关系 ')).toBe('父子');
  });

  it('只说了一头的称谓归到两头的关系词；「亲」「生」「同胞」不算另一层关系', () => {
    expect(kinTerm('生父')).toBe('父子');
    expect(kinTerm('生母')).toBe('母子');
    expect(kinTerm('亲生父亲')).toBe('父子');
    expect(kinTerm('哥哥')).toBe('兄弟');
    expect(kinTerm('兄长')).toBe('兄弟');
    expect(kinTerm('同胞兄弟')).toBe('兄弟');
    expect(kinTerm('亲姑姑')).toBe('姑侄');
    expect(kinTerm('爷爷')).toBe('祖孙');
    expect(kinTerm('祖父与孙子')).toBe('祖孙');
    expect(kinTerm('叔父')).toBe('叔侄');
  });

  it('养、义、继、名义是另一层关系，前缀留着', () => {
    expect(kinTerm('养父')).toBe('养父子');
    expect(kinTerm('养父子')).toBe('养父子');
    expect(kinTerm('养母与养子')).toBe('养母子');
    expect(kinTerm('义父女')).toBe('义父女');
    expect(kinTerm('义兄弟')).toBe('义兄弟');
    expect(kinTerm('名义父子')).toBe('名义父子');
    expect(kinTerm('名义上的叔嫂')).toBe('名义叔嫂');
    expect(kinTerm('养父子')).not.toBe(kinTerm('父子'));
  });

  it('堂表亲：「远房」「远方」去掉，堂、表留着；泛泛的亲戚归成一个词', () => {
    expect(kinTerm('远房堂兄弟')).toBe('堂兄弟');
    expect(kinTerm('远方堂兄妹')).toBe('堂兄妹');
    expect(kinTerm('堂兄弟')).not.toBe(kinTerm('兄弟'));
    expect(kinTerm('亲戚')).toBe('亲戚');
    expect(kinTerm('远房亲戚')).toBe('亲戚');
    expect(kinTerm('远房堂亲，寄居格雷拉特家')).toBe('堂亲');
    expect(kinTerm('同族')).toBe('同族');
  });

  it('归不了的不硬猜，留头一段原文', () => {
    expect(kinTerm('被保罗一家视为家人')).toBe('被保罗一家视为家人');
    expect(kinTerm('称其为儿子')).toBe('称其为儿子');
    expect(kinTerm('菲利普为艾伦生父')).toBe('菲利普为艾伦生父');
    expect(kinTerm('叔公与侄孙女')).toBe('叔公与侄孙女');
    expect(kinTerm('师叔侄')).toBe('师叔侄');
    expect(kinTerm('同族姐妹')).toBe('同族姐妹');
    expect(kinTerm('继承人')).toBe('继承人');
    expect(kinTerm('面容相似，关系亲密')).toBe('面容相似');
  });

  it('没有说明就是空串；kinTermOf 只管「亲属」', () => {
    expect(kinTerm(undefined)).toBe('');
    expect(kinTerm('  ')).toBe('');
    expect(kinTermOf({ kind: '亲属', note: '生父' })).toBe('父子');
    expect(kinTermOf({ kind: '亲属' })).toBe('');
    expect(kinTermOf({ kind: '夫妻', note: '新婚' })).toBeNull();
    expect(kinTermOf({ kind: '父子' })).toBeNull();
  });
});
