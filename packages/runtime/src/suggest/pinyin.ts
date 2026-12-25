/**
 * Lightweight, zero-dependency Chinese pinyin & initials helper for built-in
 * autocomplete. Covers common e-commerce / search terms while honoring explicit
 * `pinyin_override` values on dictionary entries for rare characters.
 */

const CHAR_PINYIN_MAP: Record<string, string> = {
  无: "wu", 线: "xian", 降: "jiang", 噪: "zao", 耳: "er", 机: "ji",
  蓝: "lan", 牙: "ya", 豆: "dou", 电: "dian", 脑: "nao", 手: "shou",
  表: "biao", 平: "ping", 板: "ban", 家: "jia", 冰: "bing", 箱: "xiang",
  空: "kong", 调: "tiao", 洗: "xi", 衣: "yi", 扫: "sao", 地: "di",
  鞋: "xie", 跑: "pao", 步: "bu", 运: "yun", 动: "dong", 户: "hu",
  外: "wai", 帐: "zhang", 篷: "peng", 羽: "yu", 绒: "rong", 服: "fu",
  套: "tao", 卫: "wei", 裤: "ku", 牛: "niu", 仔: "zai",
  包: "bao", 双: "shuang", 肩: "jian", 背: "bei", 行: "xing", 李: "li",
  美: "mei", 妆: "zhuang", 防: "fang", 晒: "shai", 霜: "shuang", 面: "mian",
  膜: "mo", 口: "kou", 红: "hong", 精: "jing", 华: "hua", 乳: "ru",
  液: "ye", 洁: "jie", 水: "shui", 母: "mu", 婴: "ying",
  奶: "nai", 粉: "fen", 纸: "zhi", 尿: "niao", 推: "tui", 车: "che",
  食: "shi", 品: "pin", 咖: "ka", 啡: "fei", 茶: "cha", 零: "ling",
  图: "tu", 书: "shu", 键: "jian", 盘: "pan", 鼠: "shu", 标: "biao",
  显: "xian", 示: "shi", 器: "qi", 相: "xiang", 音: "yin", 响: "xiang",
  充: "chong", 宝: "bao", 数: "shu", 码: "ma", 牌: "pai", 新: "xin",
  款: "kuan", 优: "you", 惠: "hui", 促: "cu", 销: "xiao", 荐: "jian",
  智: "zhi", 能: "neng", 穿: "chuan", 戴: "dai", 儿: "er", 童: "tong",
  男: "nan", 女: "nv", 轻: "qing", 薄: "bao", 游: "you", 戏: "xi",
  本: "ben", 办: "ban", 公: "gong", 折: "zhe", 叠: "die", 护: "hu",
  眼: "yan", 镜: "jing", 保: "bao", 温: "wen", 杯: "bei", 锅: "guo",
  砂: "sha", 壶: "hu", 吹: "chui", 风: "feng", 剃: "ti", 须: "xu",
  刀: "dao", 刷: "shua", 膏: "gao", 宠: "chong", 物: "wu",
  猫: "mao", 粮: "liang", 狗: "gou", 玩: "wan", 具: "ju", 积: "ji",
  木: "mu", 床: "chuang", 垫: "dian", 枕: "zhen", 头: "tou", 被: "bei",
  子: "zi", 椅: "yi", 桌: "zhuo", 灯: "deng", 台: "tai", 插: "cha",
  座: "zuo", 违: "wei", 禁: "jin", 商: "shang", 小: "xiao", 众: "zhong",
  词: "ci", 安: "an", 全: "quan", 测: "ce", 试: "shi", 索: "suo",
  尼: "ni", 苹: "ping", 果: "guo", 米: "mi", 为: "wei",
  黑: "hei", 白: "bai", 灰: "hui", 绿: "lv",
  大: "da", 中: "zhong", 号: "hao", 加: "jia", 厚: "hou", 速: "su",
  干: "gan", 透: "tou", 气: "qi", 耐: "nai", 磨: "mo", 滑: "hua",
  装: "zhuang", 衬: "chen", 衫: "shan", 裙: "qun", 短: "duan",
  袖: "xiu", 冲: "chong", 锋: "feng", 登: "deng", 山: "shan", 露: "lu",
  营: "ying", 钓: "diao", 鱼: "yu", 竿: "gan", 骑: "qi", 瑜: "yu",
  伽: "jia", 哑: "ya", 铃: "ling", 按: "an", 摩: "mo", 净: "jing",
  化: "hua", 湿: "shi", 除: "chu", 吸: "xi", 尘: "chen", 蒸: "zheng",
  烤: "kao", 破: "po", 壁: "bi", 微: "wei", 波: "bo", 炉: "lu",
  饭: "fan", 煲: "bao", 浆: "jiang", 榨: "zha",
  汁: "zhi", 坚: "jian", 饼: "bing", 巧: "qiao", 克: "ke", 力: "li",
  糖: "tang", 酸: "suan", 饮: "yin", 料: "liao", 矿: "kuang", 泉: "quan",
};

function normalizePinyinToken(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/gu, "");
}

/**
 * Returns both full pinyin and initials strings for a term. If `override` is
 * supplied (comma/space separated or raw string), it is indexed directly.
 */
export function buildPinyinKeys(
  term: string,
  override?: string | null,
): { full: string; initials: string } {
  if (override && override.trim().length > 0) {
    const cleaned = override.trim().toLowerCase();
    const parts = cleaned.split(/[\s,_-]+/u).filter(Boolean);
    if (parts.length > 1) {
      return {
        full: parts.map(normalizePinyinToken).join(""),
        initials: parts.map((p) => normalizePinyinToken(p)[0] ?? "").join(""),
      };
    }
    const single = normalizePinyinToken(cleaned);
    return { full: single, initials: single };
  }

  let full = "";
  let initials = "";
  let matchedAny = false;
  for (const ch of term.toLowerCase()) {
    const mapped = CHAR_PINYIN_MAP[ch];
    if (mapped) {
      const clean = mapped.replace(/_/gu, "");
      full += clean;
      initials += clean[0] ?? "";
      matchedAny = true;
    } else if (/[a-z0-9]/u.test(ch)) {
      full += ch;
      initials += ch;
    }
  }
  return matchedAny ? { full, initials } : { full: "", initials: "" };
}

export function isAsciiPinyinPrefix(prefix: string): boolean {
  return /^[a-z0-9]+$/u.test(prefix);
}
