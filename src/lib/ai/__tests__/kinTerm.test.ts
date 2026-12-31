import { kinNegated, kinClass, kinClassOfNote, kinRole, kinTerm, kinTermOf } from '../kinTerm';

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

describe('kinRole：单边称谓「from 是 to 的 X」→ 谁长谁幼', () => {
  it('长辈 / 年长一头的称谓：方向不动，说明原样', () => {
    expect(kinRole('父亲')).toEqual({ side: 'elder', note: '父亲' });
    expect(kinRole('养父，关系疏远')).toEqual({ side: 'elder', note: '养父，关系疏远' });
    expect(kinRole('名义上的父亲')).toEqual({ side: 'elder', note: '名义上的父亲' });
    expect(kinRole('远房堂兄')).toEqual({ side: 'elder', note: '远房堂兄' });
    expect(kinRole('哥哥')?.side).toBe('elder');
    expect(kinRole('祖父')?.side).toBe('elder');
  });

  it('晚辈 / 年幼一头的称谓：要对调，说明换成长辈一头的称谓；看不出是父是母就不猜', () => {
    expect(kinRole('儿子')).toEqual({ side: 'younger', note: '父母' });
    expect(kinRole('儿子', '艾伦是希尔达的儿子，希尔达是他生母')).toEqual({ side: 'younger', note: '母亲' });
    expect(kinRole('长子', '艾伦（菲利普长子），其父菲利普')).toEqual({ side: 'younger', note: '父亲' });
    expect(kinRole('女儿', '父母都在场')).toEqual({ side: 'younger', note: '父母' }); // 父、母都中，等于看不出
    expect(kinRole('养子，尚未相认')).toEqual({ side: 'younger', note: '养父母，尚未相认' });
    expect(kinRole('妹妹', '艾莉丝是艾伦的亲妹妹，艾伦是她哥哥')).toEqual({ side: 'younger', note: '哥哥' });
    expect(kinRole('妹妹')).toEqual({ side: 'younger', note: '兄姐' });
    expect(kinRole('孙女')).toEqual({ side: 'younger', note: '祖辈' });
    expect(kinRole('侄子', '保罗是他叔父')).toEqual({ side: 'younger', note: '叔父' });
  });

  it('称呼里的「父」不拿来认长辈（师父、父亲大人）', () => {
    expect(kinRole('儿子', '他喊了一声父亲大人，母亲在旁')).toEqual({ side: 'younger', note: '母亲' });
  });

  it('两头并称的词、认不出的说明：null（方向照模型写的）', () => {
    expect(kinRole('父子')).toBeNull();
    expect(kinRole('祖父与孙子')).toBeNull();
    expect(kinRole('被保罗一家视为家人')).toBeNull();
    expect(kinRole('')).toBeNull();
    expect(kinRole(undefined)).toBeNull();
  });

  it('换出来的说明，亲属词认得出', () => {
    expect(kinTerm(kinRole('孙女')!.note)).toBe('祖孙');
    expect(kinTerm(kinRole('养子')!.note)).toBe('养父母');
    expect(kinTerm('远房堂兄')).toBe('堂兄弟');
  });
});

describe('kinClass：亲属词 → 哪一层关系', () => {
  it('养 / 名义 / 继是同一层；父子、兄弟、祖孙、叔侄、堂表各是各的', () => {
    for (const t of ['父子', '母女', '养父子', '名义父子', '继母子', '父母', '养父母']) expect(kinClass(t)).toBe('亲子');
    for (const t of ['兄弟', '兄妹', '姐弟', '义兄弟', '兄姐']) expect(kinClass(t)).toBe('平辈');
    expect(kinClass('祖孙')).toBe('祖孙');
    expect(kinClass('叔侄')).toBe('叔侄');
    expect(kinClass('舅甥')).toBe('叔侄');
    expect(kinClass('堂兄妹')).toBe('堂表');
    expect(kinClass('翁婿')).toBe('姻亲');
    expect(kinClass('亲戚')).toBe('亲戚');
    expect(kinClass('堂亲')).toBe('亲戚');
    expect(kinClass('被保罗一家视为家人')).toBe('');
    expect(kinClass('')).toBe('');
  });
});

describe('kinRole：修饰词后面不是「父母兄弟」也拆得开', () => {
  it('名义上的儿子、亲侄、义女', () => {
    expect(kinRole('名义上的儿子')).toEqual({ side: 'younger', note: '名义上的父母' });
    expect(kinRole('亲侄', '雷震是雷师弟亲侄')).toEqual({ side: 'younger', note: '叔伯' });
    expect(kinRole('义女')).toEqual({ side: 'younger', note: '义父母' });
    expect(kinRole('亲戚')).toBeNull();
  });
});

describe('kinClassOfNote：说明 → 哪一层关系（背景用）', () => {
  it('和 kinClass(kinTerm()) 一样，另外认带排行的称谓', () => {
    expect(kinClassOfNote('生父')).toBe('亲子');
    expect(kinClassOfNote('养父子，关系疏远')).toBe('亲子');
    expect(kinClassOfNote('二哥')).toBe('平辈');
    expect(kinClassOfNote('小妹')).toBe('平辈');
    expect(kinClassOfNote('三叔')).toBe('叔侄');
    expect(kinClassOfNote('大舅')).toBe('叔侄');
    expect(kinClassOfNote('远房亲戚')).toBe('亲戚');
    expect(kinClassOfNote('称其为儿子')).toBe('');
    expect(kinClassOfNote('父子，实为叔侄')).toBe('');
    expect(kinClassOfNote(undefined)).toBe('');
    // 合并去重的键不变：「二哥」还是「二哥」
    expect(kinTerm('二哥')).toBe('二哥');
  });
});

describe('S1：后半句在否定亲属词本身的不归并', () => {
  it('「父子，实为叔侄」「母子（假的）」：给整句原文，不归成「父子」「母子」', () => {
    expect(kinTerm('父子，实为叔侄')).toBe('父子，实为叔侄');
    expect(kinTerm('母子（假的）')).toBe('母子（假的）');
    expect(kinTerm('父子，其实是养父子')).toBe('父子，其实是养父子');
    expect(kinTerm('兄妹（并非亲生）')).toBe('兄妹（并非亲生）');
    expect(kinTerm('生父，但不是亲生父亲')).toBe('生父，但不是亲生父亲');
    expect(kinTerm('姐妹，对外自称')).toBe('姐妹，对外自称');
    expect(kinTerm('疑似父子')).toBe('疑似父子');
    expect(kinTermOf({ kind: '亲属', note: '父子，实为叔侄' })).toBe('父子，实为叔侄');
    // 认不出是哪一层：背景不拿它计票
    expect(kinClass(kinTerm('父子，实为叔侄'))).toBe('');
  });

  it('后半句只是说两人处得怎样的（录像里实际出现的那些）照旧归并', () => {
    for (const tail of ['表面不认亲', '关系疏远', '尚未相认', '刚相认', '詹姆士欲杀艾伦', '已断绝关系', '艾伦隐瞒亲妹妹事实', '误会已解开', '暗中庇佑']) {
      expect(kinTerm(`父子，${tail}`)).toBe('父子');
      expect(kinNegated(`父子，${tail}`)).toBe(false);
    }
    expect(kinTerm('母子（尚未相认）')).toBe('母子');
  });

  it('kinNegated：说明里有否定 / 存疑字眼', () => {
    expect(kinNegated('父子，实为叔侄')).toBe(true);
    expect(kinNegated('并非父子')).toBe(true);
    expect(kinNegated('冒充兄长')).toBe(true);
    expect(kinNegated('父子')).toBe(false);
    expect(kinNegated(undefined)).toBe(false);
  });
});
