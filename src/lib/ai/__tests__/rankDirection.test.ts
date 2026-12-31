import { rankDirection } from '../rankDirection';

/** 返回值：该对调就是规则名（A / B / C / E），不动是 null。 */
function dir(kind: string, note: string, from: string | string[], to: string | string[], nameHint = false) {
  return rankDirection(
    { kind, note, fromForms: Array.isArray(from) ? from : [from], toForms: Array.isArray(to) ? to : [to] },
    { nameHint },
  );
}

describe('rankDirection — A：「甲与乙」并列式，两头身份分得出高低', () => {
  it('低位写在前（说明跟着 from 走）：对调', () => {
    expect(dir('上下级', '管事与掌门', '周某', '吴某')).toBe('A');
    expect(dir('上下级', '执事与堂主', '周某', '吴某')).toBe('A');
    expect(dir('主仆', '侍女与主人', '小翠', '林某')).toBe('A');
    expect(dir('主仆', '仆从与主人', '阿福', '林某')).toBe('A');
    expect(dir('上下级', '家教与家主', '周某', '吴某')).toBe('A');
    expect(dir('上下级', '外门弟子与长老', '周某', '吴某')).toBe('A');
    expect(dir('师徒', '徒弟与师父', '周某', '吴某')).toBe('A');
    expect(dir('主仆', '丫鬟与小姐', '小翠', '林某')).toBe('A');
  });

  it('高位写在前：方向本来就对，不动', () => {
    expect(dir('上下级', '掌门与管事', '吴某', '周某')).toBeNull();
    expect(dir('主仆', '主人与侍女', '林某', '小翠')).toBeNull();
    expect(dir('师徒', '师父与徒弟', '吴某', '周某')).toBeNull();
    expect(dir('上下级', '门主与弟子', '吴某', '周某')).toBeNull();
  });

  it('逗号后面的半句不影响前面的并列式', () => {
    expect(dir('上下级', '管事与掌门，深得信任', '周某', '吴某')).toBe('A');
  });

  it('同档、一头不在词表、职位高低说不清：不动', () => {
    expect(dir('上下级', '长老与堂主', '周某', '吴某')).toBeNull(); // 同档
    expect(dir('上下级', '掌门与家主', '周某', '吴某')).toBeNull(); // 同档
    expect(dir('上下级', '宰相与第一王子', '周某', '吴某')).toBeNull(); // 都不在表
    expect(dir('上下级', '门主与师叔', '周某', '吴某')).toBeNull(); // 师叔不在表
    expect(dir('上下级', '弟子与师叔', '周某', '吴某')).toBeNull();
    expect(dir('上下级', '师父与掌门', '周某', '吴某')).toBeNull(); // 师父只和徒弟一类比
    expect(dir('上下级', '管事与小姐', '周某', '吴某')).toBeNull(); // 小姐只和家里的仆人一类比
  });

  it('带「副」「前」「少」这类前缀的职位不认', () => {
    expect(dir('上下级', '弟子与副掌门', '周某', '吴某')).toBeNull();
    expect(dir('上下级', '副帮主与帮主', '周某', '吴某')).toBeNull();
    expect(dir('上下级', '管事与前掌门', '周某', '吴某')).toBeNull();
    expect(dir('上下级', '管事与少门主', '周某', '吴某')).toBeNull();
  });

  it('只动上下级 / 主仆 / 师徒', () => {
    for (const kind of ['亲属', '夫妻', '恋人', '同门', '同伴', '朋友', '盟友', '不和', '敌对', '竞争', '交易']) {
      expect(dir(kind, '管事与掌门', '周某', '吴某')).toBeNull();
      expect(dir(kind, '麾下', '周某', '吴某')).toBeNull();
    }
  });
});

describe('rankDirection — B：说明里带人名，句式看得出谁在下', () => {
  it('「乙称甲为主人 / 师父」「甲拜乙为师」「乙收甲为徒」', () => {
    expect(dir('主仆', '周平称吴安为主人', '吴安', '周平')).toBeNull(); // 吴安在上，本来就对
    expect(dir('主仆', '周平称吴安为主人', '周平', '吴安')).toBe('B');
    expect(dir('师徒', '周平拜吴安为师', '周平', '吴安')).toBe('B');
    expect(dir('师徒', '吴安收周平为徒', '周平', '吴安')).toBe('B');
    expect(dir('师徒', '吴安收周平为徒', '吴安', '周平')).toBeNull();
    expect(dir('上下级', '吴安公开称周平为骑士', '周平', '吴安')).toBe('B');
  });

  it('「甲是乙的 X」「甲成为乙手下」', () => {
    expect(dir('师徒', '周平是吴安的关门弟子', '周平', '吴安')).toBe('B');
    expect(dir('师徒', '周平是吴安的关门弟子', '吴安', '周平')).toBeNull();
    expect(dir('上下级', '周平成为吴安手下', '周平', '吴安')).toBe('B');
    expect(dir('主仆', '吴安是周平的主人', '周平', '吴安')).toBe('B');
  });

  it('只写了一头的名字：「乙最信任的将领」「乙麾下」说的是另一头', () => {
    expect(dir('上下级', '女帝最信任的将领', '白某', ['帝夕颜', '女帝'])).toBe('B');
    expect(dir('上下级', '女帝最信任的将领', ['帝夕颜', '女帝'], '白某')).toBeNull();
    expect(dir('上下级', '吴安麾下大将', '周平', '吴安')).toBe('B');
    expect(dir('师徒', '周平的师父', '周平', '吴安')).toBe('B');
  });

  it('「甲在乙麾下」「甲受雇于乙」「甲听命于乙」「受乙差遣」', () => {
    expect(dir('上下级', '周平在吴安麾下', '周平', '吴安')).toBe('B');
    expect(dir('上下级', '周平受雇于吴安', '周平', '吴安')).toBe('B');
    expect(dir('上下级', '周平受雇于吴安', '吴安', '周平')).toBeNull();
    expect(dir('上下级', '听命于吴安', '周平', '吴安')).toBe('B');
    expect(dir('上下级', '听命于周平', '周平', '吴安')).toBeNull();
    expect(dir('上下级', '受吴安差遣', '周平', '吴安')).toBe('B');
  });

  it('名字可以是别名，或带间隔号全名里的一段（「受雇于伯雷亚斯家」）', () => {
    expect(dir('上下级', '阿伦受雇于伯雷亚斯家', '阿伦', '绍罗斯·伯雷亚斯·格雷拉特')).toBe('B');
    expect(dir('上下级', '基某在伯雷亚斯麾下', '基某', '绍罗斯·伯雷亚斯·格雷拉特')).toBe('B');
  });

  it('两头共有的那一段名字不拿来认人', () => {
    expect(dir('上下级', '受雇于格雷拉特家', '阿伦·格雷拉特', '绍罗斯·伯雷亚斯·格雷拉特')).toBeNull();
  });

  it('「受其 X」：其 = to，from 在下', () => {
    expect(dir('上下级', '受其使唤', '徐某', '何管事')).toBe('B');
    expect(dir('主仆', '受其差遣', '徐某', '何某')).toBe('B');
  });

  it('句式里的名字不是这两个人：不动', () => {
    expect(dir('上下级', '受雇于伯雷亚斯家', '周平', '吴安')).toBeNull();
    expect(dir('上下级', '为郝老魔寻找蛊虫', '李某', '郝老魔')).toBeNull();
  });
});

describe('rankDirection — C：说明只有一个纯隶属词', () => {
  it('麾下 / 手下 / 属下 / 部下：from 是 to 的手下，对调', () => {
    for (const note of ['麾下', '手下', '属下', '部下']) expect(dir('上下级', note, '周某', '吴某')).toBe('C');
  });
});

describe('rankDirection — 不能碰的写法（复审 §1.3）', () => {
  it('说明只有一个下位词（弟子 / 护卫 / 女仆 / 秘书）：说的是哪一头看不出，不动', () => {
    for (const note of ['大弟子', '记名弟子', '关门弟子', '护卫', '贴身女仆', '管家兼秘书', '弟子', '侍女', '魔术老师']) {
      expect(dir('师徒', note, '周某', '吴某')).toBeNull();
      expect(dir('主仆', note, '周某', '吴某')).toBeNull();
      expect(dir('上下级', note, '周某', '吴某')).toBeNull();
    }
  });

  it('「其为 X」不算', () => {
    expect(dir('上下级', '韩立扶其为四平帮帮主', '韩立', '孙二狗')).toBeNull();
    expect(dir('上下级', '扶其为帮主', '韩立', '孙二狗')).toBeNull();
    expect(dir('上下级', '收其为徒', '韩立', '孙二狗')).toBeNull();
  });

  it('带「副」的职位不算', () => {
    expect(dir('上下级', '席铁牛为四平帮副帮主', '孙二狗', '席铁牛')).toBeNull();
    expect(dir('上下级', '周平是吴安的副手', '吴安', '周平')).toBeNull();
    expect(dir('上下级', '吴安任命周平为副堂主', '周平', '吴安')).toBeNull();
  });

  it('单说一头的职位（「乙为园主」「乙为帮主」）不算：另一头可能更高', () => {
    expect(dir('上下级', '看管药园，马师伯为园主', '韩立', '马师伯')).toBeNull();
    expect(dir('上下级', '孙二狗为四平帮帮主', '韩立', '孙二狗')).toBeNull();
  });

  it('没有主语的「奉命」不算', () => {
    expect(dir('上下级', '奉命摆弄', '何管事', '苏沐雪')).toBeNull();
    expect(dir('上下级', '火轻舞将奉命去见呼延啸', '呼延啸', '火轻舞')).toBeNull();
    expect(dir('上下级', '奉命行事', '周某', '吴某')).toBeNull();
  });

  it('职位说不清的并列式不算', () => {
    expect(dir('上下级', '宰相与第一王子', '大流士', '格拉维尔')).toBeNull();
    expect(dir('上下级', '门主与师叔', '王门主', '魁梧汉子')).toBeNull();
  });

  it('说明是空的、或只是泛泛一句：不动', () => {
    expect(rankDirection({ kind: '上下级', fromForms: ['周某'], toForms: ['吴某'] })).toBeNull();
    expect(dir('上下级', '表面师徒，暗中利用', '周某', '吴某')).toBeNull();
    expect(dir('上下级', '应称主上', '吕某', '叶某')).toBeNull();
  });
});

describe('rankDirection — 第二轮三处小修（复审 2026-12-30-atlas-round2-1a-review §1.1）', () => {
  it('师徒类别下家教只算师：「家庭教师与大小姐」不按 大小姐 > 家教 对调', () => {
    expect(dir('师徒', '家庭教师与大小姐', '鲁某', '艾某')).toBeNull();
    expect(dir('师徒', '家教与大小姐', '鲁某', '艾某')).toBeNull();
    expect(dir('师徒', '大小姐与家庭教师', '艾某', '鲁某')).toBeNull();
    expect(dir('师徒', '家教与家主', '鲁某', '菲某')).toBeNull();
    // 家教对「徒」类词照样算师，哪个类别都一样
    expect(dir('师徒', '学生与家庭教师', '艾某', '鲁某')).toBe('A');
    expect(dir('师徒', '家庭教师与学生', '鲁某', '艾某')).toBeNull();
    // 别的类别下家教还是雇员
    expect(dir('上下级', '家教与家主', '鲁某', '菲某')).toBe('A');
    expect(dir('主仆', '家庭教师与大小姐', '鲁某', '艾某')).toBe('A');
  });

  it('属格后面是底层词（「乙的第一位弟子」）：说的是哪一头看不出，不判', () => {
    expect(dir('师徒', '鲁迪的第一位弟子', '洛某', '鲁迪')).toBeNull();
    expect(dir('师徒', '鲁迪的第一位弟子', '鲁迪', '洛某')).toBeNull();
    expect(dir('主仆', '吴安的贴身护卫', '周平', '吴安')).toBeNull();
    expect(dir('主仆', '吴安的女仆', '周平', '吴安')).toBeNull();
    expect(dir('上下级', '吴安最信任的心腹', '周平', '吴安')).toBeNull();
  });

  it('属格后面是官职、或者带隶属词的，照判', () => {
    expect(dir('上下级', '女帝最信任的将领', '白某', ['帝夕颜', '女帝'])).toBe('B');
    expect(dir('上下级', '吴安的得力管事', '周平', '吴安')).toBe('B');
    expect(dir('上下级', '吴安麾下大将', '周平', '吴安')).toBe('B');
    expect(dir('上下级', '吴安手下', '周平', '吴安')).toBe('B');
    // 写全了主语的不是这种歧义，照判
    expect(dir('师徒', '周平是吴安的关门弟子', '周平', '吴安')).toBe('B');
  });

  it('名字否决：并列式的词序和名字矛盾（低位词在 to 的名字里）时 A 不动', () => {
    // v3 基线：艾伦 → 猫耳娘女仆「女仆与主人」，箭头本来是对的
    expect(dir('主仆', '女仆与主人', '艾伦', '猫耳娘女仆')).toBeNull();
    expect(dir('上下级', '管事与掌门', '钟掌门', '叶管事')).toBeNull();
    expect(dir('上下级', '弟子与长老', '李长老', '周某')).toBeNull(); // 高位词在 from 的名字里
    // 名字和词序一致、或名字里看不出：照 A
    expect(dir('上下级', '执事与堂主', '于执事', '叶某')).toBe('A');
    expect(dir('主仆', '女仆与主人', '猫耳娘女仆', '艾伦')).toBe('A');
    expect(dir('上下级', '管事与掌门', '周某', '吴某')).toBe('A');
    // 只当否决用：高位写在前的照旧不动，不新增对调（要对调得打开第 5 条）
    expect(dir('上下级', '门主与贴身亲信', '胖子', '王门主')).toBeNull();
  });
});

describe('rankDirection — 第 5 条（单独开关，默认关）：并列式里甲的身份词出现在 to 的名字里', () => {
  it('默认关：不动', () => {
    expect(dir('上下级', '门主与贴身亲信', '胖子', '王门主')).toBeNull();
  });

  it('打开：词序和 from / to 是反的，按名字认', () => {
    expect(dir('上下级', '门主与贴身亲信', '胖子', '王门主', true)).toBe('E');
    // 名字说明词序是反的，而这样读方向本来就对：A 不该再对调
    expect(dir('上下级', '管事与掌门', '钟掌门', '叶管事', true)).toBeNull();
    // 名字里看不出：照 A
    expect(dir('上下级', '管事与掌门', '周某', '吴某', true)).toBe('A');
  });
});
