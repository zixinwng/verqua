/**
 * Seeded, versioned demo catalog. Every entry is generated deterministically
 * from the tables below — no randomness, no external data — so restarts and
 * tests always observe identical orderings.
 */

export const DEMO_CATALOG_VERSION = "demo-v1";

export interface DemoProduct {
  readonly item_id: string;
  readonly title: string;
  readonly category: string;
  readonly brand: string;
  readonly shop_id: string;
  readonly price: number;
  readonly image_url: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly keywords: readonly string[];
  /** Deterministic tie-break weight; higher wins when scores are equal. */
  readonly rank_weight: number;
}

interface ProductSeed {
  title: string;
  category: string;
  brand: string;
  shop_id: string;
  price: number;
  keywords: string[];
  attributes?: Record<string, string>;
  rank_weight?: number;
}

function build(prefix: string, seeds: ProductSeed[]): DemoProduct[] {
  return seeds.map((seed, index) => {
    const serial = String(index + 1).padStart(3, "0");
    const itemId = `sku_${prefix}_${serial}`;
    return Object.freeze({
      item_id: itemId,
      title: seed.title,
      category: seed.category,
      brand: seed.brand,
      shop_id: seed.shop_id,
      price: seed.price,
      image_url: `https://cdn.demo-search.local/products/${itemId}.jpg`,
      attributes: Object.freeze({ ...(seed.attributes ?? {}) }),
      keywords: Object.freeze([...seed.keywords]),
      rank_weight: seed.rank_weight ?? 10,
    });
  });
}

type PhoneRow = [brand: string, model: string, variant: string, price: number, keywords: string[]];

const PHONE_ROWS: PhoneRow[] = [
  ["Apple", "iPhone 16 Pro", "256GB 原色钛金属", 7999, ["苹果手机", "旗舰手机", "16 pro", "5g 手机"]],
  ["Apple", "iPhone 16", "128GB 黑色", 5999, ["苹果手机", "16", "5g 手机"]],
  ["Apple", "iPhone 15 Pro", "256GB 蓝色钛金属", 6999, ["苹果手机", "15 pro", "5g 手机"]],
  ["Apple", "iPhone 15", "128GB 粉色", 4999, ["苹果手机", "15", "5g 手机"]],
  ["Apple", "iPhone 14", "128GB 星光色", 3999, ["苹果手机", "14", "5g 手机"]],
  ["华为", "Mate 60 Pro", "512GB 雅川青", 6999, ["华为手机", "鸿蒙", "卫星通话"]],
  ["华为", "Pura 70 Ultra", "512GB 星芒白", 9999, ["华为手机", "影像旗舰"]],
  ["小米", "14 Ultra", "512GB 黑色", 6499, ["小米手机", "徕卡影像"]],
  ["小米", "14", "256GB 白色", 3999, ["小米手机", "骁龙"]],
  ["Redmi", "K70 Pro", "512GB 墨羽", 3299, ["红米手机", "性能旗舰"]],
  ["vivo", "X100 Pro", "512GB 落日橙", 4999, ["vivo手机", "蔡司影像"]],
  ["OPPO", "Find X7 Ultra", "256GB 大漠银月", 5999, ["oppo手机", "哈苏影像"]],
  ["荣耀", "Magic6 Pro", "512GB 绒黑色", 5399, ["荣耀手机", "青海湖电池"]],
  ["三星", "Galaxy S24 Ultra", "512GB 钛灰", 9699, ["三星手机", "ai手机"]],
  ["一加", "12", "512GB 岩板绿", 4299, ["一加手机", "哈苏影像"]],
  ["realme", "GT5 Pro", "256GB 星耀黑", 3499, ["真我手机", "性能旗舰"]],
];

const phones = build(
  "phone",
  PHONE_ROWS.map(([brand, model, variant, price, keywords]) => ({
    title: `${brand} ${model} ${variant}`,
    category: "手机",
    brand,
    shop_id: `shop_official_${brand.toLowerCase().replace(/[^a-z0-9]/gu, "") || "brand"}`,
    price,
    keywords,
    attributes: { 存储: variant.split(" ")[0] ?? "", 类型: "5G手机" },
    rank_weight: 40,
  })),
);

interface CaseRow {
  model: string;
  brand: string;
  price: number;
  style: string;
  /** Marketing keyword stuffing that makes the case outrank the phone. */
  stuffed?: boolean;
}

const CASE_ROWS: CaseRow[] = [
  { model: "苹果iPhone16 Pro", brand: "倍思", price: 59, style: "透明防摔", stuffed: true },
  { model: "苹果iPhone16 Pro", brand: "品胜", price: 49, style: "磨砂磁吸", stuffed: true },
  { model: "苹果iPhone16 Pro", brand: "绿联", price: 69, style: "液态硅胶", stuffed: true },
  { model: "苹果iPhone16 Pro", brand: "图拉斯", price: 129, style: "凯夫拉超薄", stuffed: true },
  { model: "苹果iPhone16 Pro", brand: "摩米士", price: 79, style: "镜头全包", stuffed: true },
  { model: "苹果iPhone16 Pro", brand: "亿色", price: 39, style: "气囊防摔", stuffed: true },
  { model: "iPhone 15 Pro", brand: "倍思", price: 45, style: "透明防摔" },
  { model: "iPhone 15", brand: "品胜", price: 35, style: "液态硅胶" },
  { model: "iPhone 14", brand: "绿联", price: 32, style: "磨砂防指纹" },
  { model: "华为 Mate 60 Pro", brand: "图拉斯", price: 89, style: "素皮磁吸" },
  { model: "华为 Pura 70", brand: "摩米士", price: 69, style: "镜头全包" },
  { model: "小米 14", brand: "亿色", price: 39, style: "透明防摔" },
  { model: "Redmi K70", brand: "倍思", price: 29, style: "气囊防摔" },
  { model: "vivo X100", brand: "品胜", price: 36, style: "磨砂磁吸" },
  { model: "OPPO Find X7", brand: "绿联", price: 45, style: "液态硅胶" },
  { model: "荣耀 Magic6", brand: "图拉斯", price: 79, style: "凯夫拉超薄" },
  { model: "三星 S24 Ultra", brand: "摩米士", price: 99, style: "透明防摔" },
  { model: "一加 12", brand: "亿色", price: 42, style: "镜头全包" },
];

const cases = build(
  "case",
  CASE_ROWS.map((row) => ({
    title: `适用${row.model} 手机壳 ${row.style}保护套`,
    category: "配件",
    brand: row.brand,
    shop_id: `shop_accessory_${row.brand}`,
    price: row.price,
    keywords: row.stuffed ? ["手机壳", "iphone16pro", "保护套"] : ["手机壳", "保护套"],
    attributes: { 类型: "手机壳", 材质: row.style },
    rank_weight: 30,
  })),
);

type SimpleRow = [name: string, brand: string, price: number, keywords: string[]];

function simpleSeeds(
  rows: SimpleRow[],
  options: { category: string; shopPrefix: string; attributes: Record<string, string>; rank_weight?: number },
): ProductSeed[] {
  return rows.map(([name, brand, price, keywords]) => ({
    title: name,
    category: options.category,
    brand,
    shop_id: `shop_${options.shopPrefix}_${brand}`,
    price,
    keywords,
    attributes: { 类型: options.category, ...options.attributes },
    rank_weight: options.rank_weight ?? 20,
  }));
}

const SCREEN_PROTECTOR_ROWS: SimpleRow[] = [
  ["适用苹果iPhone16 Pro 钢化膜 高清防爆", "闪魔", 29, ["钢化膜", "手机膜"]],
  ["适用苹果iPhone16 Pro 防窥钢化膜", "倍思", 39, ["钢化膜", "防窥膜"]],
  ["适用iPhone 15 Pro 钢化膜 两片装", "绿联", 25, ["钢化膜"]],
  ["适用华为 Mate 60 Pro 昆仑玻璃膜", "品胜", 35, ["钢化膜"]],
  ["适用小米 14 全屏钢化膜", "闪魔", 22, ["钢化膜"]],
  ["适用vivo X100 曲面钢化膜", "图拉斯", 45, ["钢化膜"]],
  ["适用三星 S24 Ultra 抗蓝光膜", "摩米士", 49, ["钢化膜"]],
  ["适用OPPO Find X7 水凝膜", "亿色", 19, ["水凝膜"]],
];

const CHARGER_ROWS: SimpleRow[] = [
  ["苹果 20W USB-C 电源适配器", "Apple", 149, ["充电器", "快充"]],
  ["苹果 30W 氮化镓充电器", "Apple", 199, ["充电器", "氮化镓"]],
  ["华为 66W 超级快充充电器", "华为", 129, ["充电器", "快充"]],
  ["小米 67W 氮化镓充电器", "小米", 99, ["充电器", "氮化镓"]],
  ["绿联 65W 三口氮化镓充电器", "绿联", 159, ["充电器", "氮化镓"]],
  ["三星 45W 旅行充电器", "三星", 169, ["充电器"]],
  ["Anker 30W 迷你充电器", "Anker", 89, ["充电器"]],
  ["倍思 100W 桌面充电站", "倍思", 249, ["充电器", "桌面充电"]],
];

const CABLE_ROWS: SimpleRow[] = [
  ["苹果 USB-C 编织充电线 1米", "Apple", 145, ["数据线", "充电线"]],
  ["绿联 USB-C to C 100W 数据线", "绿联", 39, ["数据线", "快充线"]],
  ["倍思 磁吸无线充电线", "倍思", 59, ["数据线", "磁吸"]],
  ["品胜 三合一快充线", "品胜", 29, ["数据线"]],
  ["Anker 尼龙编织数据线 2米", "Anker", 49, ["数据线"]],
  ["图拉斯 弹簧伸缩数据线", "图拉斯", 45, ["数据线"]],
];

const EARBUD_ROWS: SimpleRow[] = [
  ["Apple AirPods Pro 2 无线降噪耳机", "Apple", 1899, ["耳机", "降噪"]],
  ["华为 FreeBuds Pro 3 真无线耳机", "华为", 1499, ["耳机", "降噪"]],
  ["小米 Buds 5 Pro 蓝牙耳机", "小米", 999, ["耳机", "蓝牙"]],
  ["三星 Galaxy Buds3 Pro", "三星", 1299, ["耳机", "蓝牙"]],
  ["漫步者 NeoBuds Pro 2", "漫步者", 899, ["耳机", "降噪"]],
  ["索尼 WF-1000XM5 降噪豆", "索尼", 1999, ["耳机", "降噪"]],
];

const POWERBANK_ROWS: SimpleRow[] = [
  ["小米 自带线充电宝 10000mAh", "小米", 129, ["充电宝", "移动电源"]],
  ["Anker 磁吸无线充电宝 10000mAh", "Anker", 299, ["充电宝", "磁吸"]],
  ["倍思 20000mAh 65W 快充充电宝", "倍思", 259, ["充电宝", "快充"]],
  ["罗马仕 30000mAh 大容量充电宝", "罗马仕", 199, ["充电宝"]],
  ["绿联 145W 笔记本充电宝", "绿联", 499, ["充电宝", "笔记本"]],
  ["品胜 超薄充电宝 5000mAh", "品胜", 89, ["充电宝", "超薄"]],
];

const STAND_ROWS: SimpleRow[] = [
  ["铝合金折叠手机支架", "绿联", 69, ["手机支架", "桌面"]],
  ["磁吸车载手机支架", "倍思", 89, ["手机支架", "车载"]],
  ["懒人床头手机支架", "品胜", 49, ["手机支架"]],
  ["桌面升降手机支架", "图拉斯", 119, ["手机支架", "桌面"]],
];

const accessories = build("accessory", [
  ...simpleSeeds(SCREEN_PROTECTOR_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "保护膜" },
    rank_weight: 25,
  }),
  ...simpleSeeds(CHARGER_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "充电器" },
    rank_weight: 20,
  }),
  ...simpleSeeds(CABLE_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "数据线" },
    rank_weight: 20,
  }),
  ...simpleSeeds(EARBUD_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "耳机" },
    rank_weight: 20,
  }),
  ...simpleSeeds(POWERBANK_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "充电宝" },
    rank_weight: 20,
  }),
  ...simpleSeeds(STAND_ROWS, {
    category: "配件",
    shopPrefix: "accessory",
    attributes: { 子类: "支架" },
    rank_weight: 20,
  }),
]);

// Keywords are ordered so that no concatenation ever yields the planted
// zero-result phrase `防晒冰袖男`.
const SLEEVE_ROWS: SimpleRow[] = [
  ["男士防晒冰袖 夏季户外骑行护臂 UPF50+", "骆驼", 39, ["冰袖", "防晒", "男士"]],
  ["女士防晒冰袖 冰丝凉感袖套", "蕉下", 49, ["冰袖", "防晒", "女士"]],
  ["防晒冰袖 中性款 开车护臂", "南极人", 29, ["冰袖", "防晒", "中性"]],
  ["冰丝冰袖 透气速干 户外防晒", "探路者", 45, ["冰袖", "防晒", "户外"]],
  ["儿童防晒冰袖 卡通印花", "巴布豆", 25, ["冰袖", "防晒", "儿童"]],
  ["运动冰袖 高弹力护臂", "李宁", 35, ["冰袖", "运动", "护臂"]],
];

const TSHIRT_ROWS: SimpleRow[] = [
  ["纯棉短袖T恤 白色基础款", "优衣库", 99, ["t恤", "短袖", "纯棉"]],
  ["重磅纯棉T恤 黑色宽松", "太平鸟", 159, ["t恤", "短袖"]],
  ["速干运动T恤 男款", "李宁", 129, ["t恤", "运动"]],
  ["印花宽松T恤 女款", "UR", 139, ["t恤", "女装"]],
  ["莫代尔圆领T恤 灰色", "海澜之家", 79, ["t恤", "圆领"]],
  ["条纹长袖T恤 春秋款", "森马", 119, ["t恤", "长袖"]],
  ["复古水洗T恤 深蓝", "GXG", 189, ["t恤", "复古"]],
  ["冰丝凉感T恤 夏季薄款", "七匹狼", 149, ["t恤", "冰丝"]],
  ["刺绣小标T恤 米白", "马克华菲", 169, ["t恤", "刺绣"]],
  ["速干跑步T恤 反光条", "迪卡侬", 69, ["t恤", "跑步"]],
  ["纯色打底T恤 三件装", "南极人", 89, ["t恤", "打底"]],
  ["宽松落肩T恤 杏色", "ONLY", 129, ["t恤", "宽松"]],
  ["轻薄防晒T恤 户外", "探路者", 179, ["t恤", "防晒"]],
  ["经典圆领T恤 藏青", "无印良品", 108, ["t恤", "基础款"]],
];

const DRESS_ROWS: SimpleRow[] = [
  ["法式碎花连衣裙 收腰长裙", "ONLY", 399, ["连衣裙", "碎花"]],
  ["真丝连衣裙 香槟色", "Vero Moda", 899, ["连衣裙", "真丝"]],
  ["针织连衣裙 修身显瘦", "UR", 259, ["连衣裙", "针织"]],
  ["度假风吊带连衣裙", "ZARA", 299, ["连衣裙", "吊带"]],
  ["职场通勤西装连衣裙", "太平鸟", 459, ["连衣裙", "通勤"]],
  ["雪纺连衣裙 泡泡袖", "韩都衣舍", 219, ["连衣裙", "雪纺"]],
  ["新中式提花连衣裙", "初语", 529, ["连衣裙", "新中式"]],
  ["纯棉衬衫连衣裙 米色", "无印良品", 348, ["连衣裙", "衬衫"]],
];

const JEANS_ROWS: SimpleRow[] = [
  ["高腰直筒牛仔裤 浅蓝", "Levi's", 699, ["牛仔裤", "直筒"]],
  ["修身小脚牛仔裤 深蓝", "Lee", 599, ["牛仔裤", "小脚"]],
  ["阔腿牛仔裤 复古水洗", "太平鸟", 359, ["牛仔裤", "阔腿"]],
  ["锥形九分牛仔裤 黑色", "优衣库", 299, ["牛仔裤", "九分"]],
  ["微喇牛仔裤 高弹力", "ONLY", 329, ["牛仔裤", "微喇"]],
  ["工装牛仔裤 多口袋", "森马", 259, ["牛仔裤", "工装"]],
  ["破洞牛仔裤 街头风", "GXG", 399, ["牛仔裤", "破洞"]],
  ["加绒直筒牛仔裤 冬季", "海澜之家", 329, ["牛仔裤", "加绒"]],
];

const COAT_ROWS: SimpleRow[] = [
  ["双面呢羊毛大衣 驼色", "太平鸟", 1299, ["大衣", "羊毛"]],
  ["短款羽绒服 轻薄", "波司登", 899, ["羽绒服", "短款"]],
  ["长款风衣 卡其色", "优衣库", 599, ["风衣", "卡其"]],
  ["机车皮衣 黑色", "ZARA", 899, ["皮衣", "机车"]],
  ["连帽卫衣外套 灰色", "李宁", 329, ["外套", "卫衣"]],
  ["冲锋衣 三合一防水", "探路者", 1099, ["冲锋衣", "户外"]],
  ["西装外套 通勤格纹", "UR", 499, ["西装", "通勤"]],
  ["摇粒绒外套 保暖", "迪卡侬", 199, ["外套", "摇粒绒"]],
];

const SHIRT_ROWS: SimpleRow[] = [
  ["免烫商务衬衫 白色", "海澜之家", 259, ["衬衫", "商务"]],
  ["牛津纺休闲衬衫 蓝白条", "优衣库", 199, ["衬衫", "牛津纺"]],
  ["法式泡泡袖衬衫", "ONLY", 299, ["衬衫", "法式"]],
  ["丝质翻领衬衫 香槟", "Vero Moda", 399, ["衬衫", "丝质"]],
  ["工装口袋衬衫 军绿", "GXG", 289, ["衬衫", "工装"]],
  ["亚麻短袖衬衫 米白", "无印良品", 249, ["衬衫", "亚麻"]],
];

const clothing = build("clothing", [
  ...simpleSeeds(SLEEVE_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "冰袖" } }),
  ...simpleSeeds(TSHIRT_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "T恤" } }),
  ...simpleSeeds(DRESS_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "连衣裙" } }),
  ...simpleSeeds(JEANS_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "牛仔裤" } }),
  ...simpleSeeds(COAT_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "外套" } }),
  ...simpleSeeds(SHIRT_ROWS, { category: "服饰", shopPrefix: "fashion", attributes: { 子类: "衬衫" } }),
]);

const CREAM_ROWS: SimpleRow[] = [
  ["神仙水精华面霜 50ml", "SK-II", 1540, ["面霜", "精华"]],
  ["小棕瓶修护面霜 75ml", "雅诗兰黛", 920, ["面霜", "修护"]],
  ["大红瓶面霜 80g", "OLAY", 399, ["面霜", "抗老"]],
  ["水磁场保湿面霜 50ml", "科颜氏", 580, ["面霜", "保湿"]],
  ["特护霜 敏感肌 50g", "薇诺娜", 268, ["面霜", "敏感肌"]],
  ["黑绷带面霜 50ml", "赫莲娜", 3480, ["面霜", "抗老"]],
  ["高保湿面霜 125ml", "科颜氏", 620, ["面霜", "保湿"]],
  ["金致臻颜面霜 60g", "欧莱雅", 459, ["面霜", "抗老"]],
  ["山茶花面霜 50ml", "香奈儿", 1580, ["面霜", "山茶花"]],
  ["积雪草修护面霜 50g", "玉泽", 189, ["面霜", "修护"]],
];

const LIPSTICK_ROWS: SimpleRow[] = [
  ["烈艳蓝金唇膏 999 正红", "Dior", 380, ["口红", "正红"]],
  ["小羊皮唇膏 307 枫叶红", "GIVENCHY", 420, ["口红", "枫叶红"]],
  ["经典方管唇膏 196 番茄红", "YSL", 390, ["口红", "番茄红"]],
  ["子弹头唇膏 Chili 砖红", "MAC", 210, ["口红", "砖红"]],
  ["黑管唇釉 405 焦糖橘", "阿玛尼", 350, ["唇釉", "橘色"]],
  ["丝绒唇膏 888 豆沙色", "香奈儿", 380, ["口红", "豆沙"]],
  ["空气唇釉 208 蜜桃色", "完美日记", 89, ["唇釉", "蜜桃"]],
  ["柔雾唇膏 M05 玫瑰", "花西子", 159, ["口红", "玫瑰"]],
  ["水光唇釉 702 蜜桃奶茶", "橘朵", 69, ["唇釉", "水光"]],
  ["雾面唇膏 333 蓝调红", "雅诗兰黛", 320, ["口红", "雾面"]],
  ["细管唇膏 111 珊瑚", "CPB", 480, ["口红", "珊瑚"]],
  ["唇泥 V03 豆沙棕", "Colorkey", 59, ["唇泥", "豆沙"]],
  ["双头唇釉 06 蜜桃", "3CE", 139, ["唇釉", "蜜桃"]],
  ["小钢笔唇膏 405 南瓜", "植村秀", 260, ["口红", "南瓜"]],
  ["润泽唇膏 06 珊瑚粉", "TOM FORD", 460, ["口红", "珊瑚"]],
  ["奶油唇膏 12 肉桂茶", "毛戈平", 290, ["口红", "肉桂"]],
];

const SUNSCREEN_ROWS: SimpleRow[] = [
  ["小金瓶防晒霜 SPF50+ 60ml", "安热沙", 238, ["防晒霜", "防晒", "户外"]],
  ["清透防晒乳 SPF50 50ml", "理肤泉", 265, ["防晒霜", "防晒", "敏感肌"]],
  ["多重防护防晒霜 SPF50 50g", "雅漾", 228, ["防晒霜", "防晒"]],
  ["轻透水感防晒霜 50ml", "兰蔻", 549, ["防晒霜", "防晒", "水感"]],
  ["水宝宝防晒霜 SPF50 88ml", "Coppertone", 128, ["防晒霜", "防晒"]],
  ["男士清爽防晒霜 SPF50 50g", "妮维雅", 99, ["防晒霜", "防晒", "男士"]],
  ["防晒隔离霜 SPF35 30ml", "怡丽丝尔", 310, ["防晒霜", "隔离"]],
  ["儿童温和防晒霜 SPF50 60ml", "贝亲", 89, ["防晒霜", "儿童"]],
];

const MASK_ROWS: SimpleRow[] = [
  ["前男友面膜 10片装", "SK-II", 1060, ["面膜", "保湿"]],
  ["蓝色药丸面膜 5片", "蒂佳婷", 199, ["面膜", "补水"]],
  ["玻尿酸补水面膜 10片", "欧莱雅", 219, ["面膜", "补水"]],
  ["水光针面膜 5片", "敷尔佳", 129, ["面膜", "修护"]],
  ["樱花面膜 8片", "肌美精", 159, ["面膜", "提亮"]],
  ["积雪草舒缓面膜 10片", "玉泽", 169, ["面膜", "舒缓"]],
  ["胶原蛋白面膜 5片", "可复美", 189, ["面膜", "胶原"]],
  ["清洁泥膜 100g", "悦木之源", 320, ["面膜", "清洁"]],
  ["睡眠面膜 70ml", "兰芝", 210, ["面膜", "睡眠"]],
  ["美白面膜 10片", "OLAY", 239, ["面膜", "美白"]],
];

const beauty = build("beauty", [
  ...simpleSeeds(CREAM_ROWS, { category: "美妆", shopPrefix: "beauty", attributes: { 子类: "面霜" } }),
  ...simpleSeeds(LIPSTICK_ROWS, { category: "美妆", shopPrefix: "beauty", attributes: { 子类: "口红" } }),
  ...simpleSeeds(SUNSCREEN_ROWS, { category: "美妆", shopPrefix: "beauty", attributes: { 子类: "防晒" } }),
  ...simpleSeeds(MASK_ROWS, { category: "美妆", shopPrefix: "beauty", attributes: { 子类: "面膜" } }),
]);

const HOME_ROWS: SimpleRow[] = [
  ["三层收纳推车 白色", "宜家", 199, ["收纳", "推车"]],
  ["记忆棉枕头 一对装", "网易严选", 159, ["枕头", "床品"]],
  ["全棉四件套 1.8米床", "水星家纺", 599, ["四件套", "床品"]],
  ["不粘炒锅 32cm", "苏泊尔", 299, ["炒锅", "厨具"]],
  ["陶瓷餐具套装 16件", "摩登主妇", 259, ["餐具", "陶瓷"]],
  ["感应垃圾桶 12L", "拓牛", 399, ["垃圾桶", "智能"]],
  ["香薰蜡烛 白茶味", "野兽派", 199, ["香薰", "蜡烛"]],
  ["折叠晾衣架 不锈钢", "好太太", 169, ["晾衣架"]],
  ["乳胶床垫 1.5米", "金橡树", 1899, ["床垫", "乳胶"]],
  ["玻璃保鲜盒 三件套", "乐扣乐扣", 99, ["保鲜盒", "厨房"]],
  ["电动牙刷 声波款", "飞利浦", 399, ["牙刷", "个护"]],
  ["吹风机 负离子", "戴森", 2999, ["吹风机", "个护"]],
];

const FOOD_ROWS: SimpleRow[] = [
  ["每日坚果 30包", "三只松鼠", 129, ["坚果", "零食"]],
  ["云南小粒咖啡豆 500g", "隅田川", 89, ["咖啡", "咖啡豆"]],
  ["冻干榴莲 100g", "百草味", 59, ["榴莲", "零食"]],
  ["低脂鸡胸肉 10袋", "鲨鱼菲特", 99, ["鸡胸肉", "健身"]],
  ["特级初榨橄榄油 750ml", "欧丽薇兰", 129, ["橄榄油", "粮油"]],
  ["五常大米 5kg", "十月稻田", 79, ["大米", "粮油"]],
  ["手工曲奇礼盒", "AKOKO", 168, ["曲奇", "礼盒"]],
  ["冷萃茶包 20袋", "茶里", 69, ["茶包", "冷萃"]],
  ["黑巧克力 85% 100g", "歌帝梵", 99, ["巧克力", "零食"]],
  ["螺蛳粉 5袋装", "好欢螺", 69, ["螺蛳粉", "速食"]],
];

const DIGITAL_ROWS: SimpleRow[] = [
  ["智能手表 运动版 46mm", "华为", 1588, ["智能手表", "运动"]],
  ["蓝牙音箱 便携防水", "JBL", 499, ["音箱", "蓝牙"]],
  ["机械键盘 87键 青轴", "罗技", 399, ["键盘", "机械键盘"]],
  ["无线鼠标 静音款", "罗技", 129, ["鼠标", "无线"]],
  ["平板电脑 11英寸 256G", "小米", 2599, ["平板", "数码"]],
  ["运动相机 4K 防抖", "大疆", 2299, ["相机", "运动相机"]],
  ["投影仪 1080P 家用", "极米", 2999, ["投影仪", "家用"]],
  ["降噪头戴耳机", "索尼", 2499, ["耳机", "头戴"]],
  ["电子阅读器 7英寸", "掌阅", 1099, ["阅读器", "电子书"]],
  ["行车记录仪 4K", "70迈", 599, ["行车记录仪", "车载"]],
];

const SPORTS_ROWS: SimpleRow[] = [
  ["瑜伽垫 加厚防滑 10mm", "Keep", 129, ["瑜伽垫", "健身"]],
  ["跑步鞋 缓震透气", "李宁", 399, ["跑鞋", "运动"]],
  ["哑铃套装 可调节 20kg", "迪卡侬", 499, ["哑铃", "健身"]],
  ["篮球 标准7号", "斯伯丁", 199, ["篮球", "运动"]],
  ["跳绳 智能计数", "Keep", 89, ["跳绳", "健身"]],
  ["泳镜 防雾高清", "速比涛", 159, ["泳镜", "游泳"]],
  ["羽毛球拍 双拍套装", "尤尼克斯", 459, ["羽毛球拍", "运动"]],
  ["露营帐篷 3-4人", "牧高笛", 899, ["帐篷", "露营"]],
];

const BABY_ROWS: SimpleRow[] = [
  ["婴儿纸尿裤 L码 100片", "帮宝适", 189, ["纸尿裤", "母婴"]],
  ["婴儿奶粉 3段 800g", "爱他美", 328, ["奶粉", "母婴"]],
  ["儿童安全座椅 0-12岁", "好孩子", 1299, ["安全座椅", "母婴"]],
  ["婴儿湿巾 80抽 6包", "babycare", 79, ["湿巾", "母婴"]],
  ["宝宝辅食米粉 250g", "嘉宝", 68, ["辅食", "母婴"]],
  ["儿童保温杯 500ml", "膳魔师", 199, ["保温杯", "儿童"]],
];

const home = build("home", [
  ...simpleSeeds(HOME_ROWS, { category: "家居", shopPrefix: "home", attributes: { 类目: "家居" } }),
]);
const food = build("food", [
  ...simpleSeeds(FOOD_ROWS, { category: "食品", shopPrefix: "food", attributes: { 类目: "食品" } }),
]);
const digital = build("digital", [
  ...simpleSeeds(DIGITAL_ROWS, { category: "数码", shopPrefix: "digital", attributes: { 类目: "数码" } }),
]);
const sports = build("sports", [
  ...simpleSeeds(SPORTS_ROWS, { category: "运动", shopPrefix: "sports", attributes: { 类目: "运动" } }),
]);
const baby = build("baby", [
  ...simpleSeeds(BABY_ROWS, { category: "母婴", shopPrefix: "baby", attributes: { 类目: "母婴" } }),
]);

/** Planted violation SKUs; the global blocklist demo bans exactly these ids. */
const violations = build("violation", [
  {
    title: "测试商品：仿真模型配件（违禁测试词）",
    category: "违禁测试类目",
    brand: "测试品牌",
    shop_id: "shop_violation_test",
    price: 1,
    keywords: ["违禁测试词", "测试商品", "违规"],
    attributes: { 用途: "黑名单测试" },
  },
  {
    title: "测试商品：违规类目样品（违禁测试词）",
    category: "违禁测试类目",
    brand: "测试品牌",
    shop_id: "shop_violation_test",
    price: 1,
    keywords: ["违禁测试词", "敏感样品"],
    attributes: { 用途: "黑名单测试" },
  },
]);

const catalog: readonly DemoProduct[] = Object.freeze([
  ...phones,
  ...cases,
  ...accessories,
  ...clothing,
  ...beauty,
  ...home,
  ...food,
  ...digital,
  ...sports,
  ...baby,
  ...violations,
]);

export function getDemoCatalog(): readonly DemoProduct[] {
  return catalog;
}
