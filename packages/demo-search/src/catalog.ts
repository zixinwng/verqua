/**
 * Seeded, versioned demo catalog (`demo-v2`). Every entry is generated
 * deterministically from the tables below — no randomness, no external data — so
 * restarts and tests always observe identical orderings.
 */

export const DEMO_CATALOG_VERSION = "demo-v2";

export type DemoShopType = "official_flagship" | "third_party";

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
  shop_id?: string;
  price: number;
  keywords: string[];
  attributes?: Record<string, string>;
  rank_weight?: number;
}

interface ShopMeta {
  id: string;
  name: string;
  type: DemoShopType;
  aliases: string[];
}

const CUSTOM_SHOPS: Record<string, ShopMeta> = {
  shop_sports_specialty: {
    id: "shop_sports_specialty",
    name: "运动鞋专营店",
    type: "third_party",
    aliases: ["运动鞋专营店"],
  },
  shop_violation_test: {
    id: "shop_violation_test",
    name: "违规测试店",
    type: "third_party",
    aliases: [],
  },
};

const OFFICIAL_BRANDS: Record<string, { slug: string; name: string; aliases: string[] }> = {
  Apple: { slug: "apple", name: "苹果官方旗舰店", aliases: ["苹果官方旗舰店"] },
  苹果: { slug: "apple", name: "苹果官方旗舰店", aliases: ["苹果官方旗舰店"] },
  索尼: { slug: "sony", name: "索尼官方旗舰店", aliases: ["索尼旗舰店", "索尼官方旗舰店"] },
  "De'Longhi": { slug: "delonghi", name: "德龙官方旗舰店", aliases: ["德龙官方店", "德龙官方旗舰店"] },
  德龙: { slug: "delonghi", name: "德龙官方旗舰店", aliases: ["德龙官方店", "德龙官方旗舰店"] },
  飞利浦: { slug: "philips", name: "飞利浦官方旗舰店", aliases: ["飞利浦官方旗舰店"] },
  蕉下: { slug: "banxia", name: "蕉下官方旗舰店", aliases: ["蕉下防晒旗舰店", "蕉下官方旗舰店"] },
  华为: { slug: "huawei", name: "华为官方旗舰店", aliases: ["华为官方旗舰店"] },
  小米: { slug: "xiaomi", name: "小米官方旗舰店", aliases: ["小米官方旗舰店"] },
  三星: { slug: "samsung", name: "三星官方旗舰店", aliases: ["三星官方旗舰店"] },
  OPPO: { slug: "oppo", name: "OPPO官方旗舰店", aliases: ["OPPO官方旗舰店"] },
  vivo: { slug: "vivo", name: "vivo官方旗舰店", aliases: ["vivo官方旗舰店"] },
  荣耀: { slug: "honor", name: "荣耀官方旗舰店", aliases: ["荣耀官方旗舰店"] },
  Redmi: { slug: "redmi", name: "Redmi官方旗舰店", aliases: ["Redmi官方旗舰店"] },
  realme: { slug: "realme", name: "realme官方旗舰店", aliases: ["realme官方旗舰店"] },
  一加: { slug: "oneplus", name: "一加官方旗舰店", aliases: ["一加官方旗舰店"] },
  罗技: { slug: "logitech", name: "罗技官方旗舰店", aliases: ["罗技官方旗舰店"] },
  雷蛇: { slug: "razer", name: "雷蛇官方旗舰店", aliases: ["雷蛇官方旗舰店"] },
  Keychron: { slug: "keychron", name: "Keychron官方旗舰店", aliases: ["Keychron官方旗舰店"] },
  漫步者: { slug: "edifier", name: "漫步者官方旗舰店", aliases: ["漫步者官方旗舰店"] },
  Bose: { slug: "bose", name: "Bose官方旗舰店", aliases: ["Bose官方旗舰店"] },
  李宁: { slug: "lining", name: "李宁官方旗舰店", aliases: ["李宁官方旗舰店"] },
  安踏: { slug: "anta", name: "安踏官方旗舰店", aliases: ["安踏官方旗舰店"] },
  耐克: { slug: "nike", name: "耐克官方旗舰店", aliases: ["耐克官方旗舰店"] },
  迪卡侬: { slug: "decathlon", name: "迪卡侬官方旗舰店", aliases: ["迪卡侬官方旗舰店"] },
  探路者: { slug: "toread", name: "探路者官方旗舰店", aliases: ["探路者官方旗舰店"] },
  骆驼: { slug: "camel", name: "骆驼官方旗舰店", aliases: ["骆驼官方旗舰店"] },
  牧高笛: { slug: "mobigarden", name: "牧高笛官方旗舰店", aliases: ["牧高笛官方旗舰店"] },
  蕉内: { slug: "bananain", name: "蕉内官方旗舰店", aliases: ["蕉内官方旗舰店"] },
  贝亲: { slug: "pigeon", name: "贝亲官方旗舰店", aliases: ["贝亲官方旗舰店"] },
  好孩子: { slug: "goodbaby", name: "好孩子官方旗舰店", aliases: ["好孩子官方旗舰店"] },
  新秀丽: { slug: "samsonite", name: "新秀丽官方旗舰店", aliases: ["新秀丽官方旗舰店"] },
  美的: { slug: "midea", name: "美的官方旗舰店", aliases: ["美的官方旗舰店"] },
  苏泊尔: { slug: "supor", name: "苏泊尔官方旗舰店", aliases: ["苏泊尔官方旗舰店"] },
  九阳: { slug: "joyoung", name: "九阳官方旗舰店", aliases: ["九阳官方旗舰店"] },
  小熊: { slug: "bear", name: "小熊官方旗舰店", aliases: ["小熊官方旗舰店"] },
  SKG: { slug: "skg", name: "SKG官方旗舰店", aliases: ["SKG官方旗舰店"] },
  Keep: { slug: "keep", name: "Keep官方旗舰店", aliases: ["Keep官方旗舰店"] },
};

function slugPart(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "")
    .slice(0, 24);
}

function resolveShop(
  brand: string,
  explicitShopId: string | undefined,
  fallbackPrefix: string,
): ShopMeta {
  if (explicitShopId) {
    const custom = CUSTOM_SHOPS[explicitShopId];
    if (custom) return custom;
    const official = Object.values(OFFICIAL_BRANDS).find(
      (entry) => `shop_official_${entry.slug}` === explicitShopId,
    );
    if (official) {
      return {
        id: explicitShopId,
        name: official.name,
        type: "official_flagship",
        aliases: [...official.aliases],
      };
    }
    return {
      id: explicitShopId,
      name: `${brand}专营店`,
      type: "third_party",
      aliases: [],
    };
  }
  const officialBrand = OFFICIAL_BRANDS[brand];
  if (officialBrand) {
    return {
      id: `shop_official_${officialBrand.slug}`,
      name: officialBrand.name,
      type: "official_flagship",
      aliases: [...officialBrand.aliases],
    };
  }
  const brandSlug = slugPart(brand) || "local";
  return {
    id: `shop_${fallbackPrefix}_${brandSlug}`,
    name: `${brand}专营店`,
    type: "third_party",
    aliases: [],
  };
}

function build(prefix: string, seeds: ProductSeed[]): DemoProduct[] {
  return seeds.map((seed, index) => {
    const serial = String(index + 1).padStart(3, "0");
    const itemId = `sku_${prefix}_${serial}`;
    const shop = resolveShop(seed.brand, seed.shop_id, prefix);
    const keywords = [...seed.keywords];
    for (const alias of shop.aliases) {
      if (!keywords.includes(alias)) keywords.push(alias);
    }
    return Object.freeze({
      item_id: itemId,
      title: seed.title,
      category: seed.category,
      brand: seed.brand,
      shop_id: shop.id,
      price: seed.price,
      image_url: `https://cdn.demo-search.local/products/${itemId}.jpg`,
      attributes: Object.freeze({
        ...(seed.attributes ?? {}),
        shop_name: shop.name,
        shop_type: shop.type,
      }),
      keywords: Object.freeze(keywords),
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
  ["Apple", "iPhone 16 Pro Max", "512GB 沙漠色钛金属", 9999, ["苹果手机", "16 pro max", "旗舰手机", "5g 手机"]],
  ["Apple", "iPhone 16 Plus", "256GB 群青色", 6999, ["苹果手机", "16 plus", "5g 手机"]],
  ["华为", "Mate 70 Pro", "512GB 雪域白", 8499, ["华为手机", "鸿蒙", "旗舰手机"]],
  ["华为", "Mate 70", "256GB 曜石黑", 6499, ["华为手机", "鸿蒙"]],
  ["小米", "15 Pro", "512GB 岩石灰", 5999, ["小米手机", "徕卡影像"]],
  ["OPPO", "Find X8 Pro", "512GB 晨曦白", 6499, ["oppo手机", "哈苏影像"]],
  ["vivo", "X200 Pro", "512GB 宝石蓝", 5999, ["vivo手机", "蔡司影像"]],
  ["荣耀", "Magic7 Pro", "512GB 月影灰", 5699, ["荣耀手机", "青海湖电池"]],
];

const phones = build(
  "phone",
  PHONE_ROWS.map(([brand, model, variant, price, keywords]) => ({
    title: `${brand} ${model} ${variant}`,
    category: "手机",
    brand,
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
    price: row.price,
    keywords: row.stuffed ? ["手机壳", "iphone16pro", "保护套"] : ["手机壳", "保护套"],
    attributes: { 类型: "手机壳", 材质: row.style },
    rank_weight: 30,
  })),
);

type SimpleRow = [
  name: string,
  brand: string,
  price: number,
  keywords: string[],
  shopId?: string,
  rankWeight?: number,
];

function simpleSeeds(
  rows: SimpleRow[],
  options: { category: string; shopPrefix?: string; attributes: Record<string, string>; rank_weight?: number },
): ProductSeed[] {
  return rows.map(([name, brand, price, keywords, shopId, rankWeight]) => ({
    title: name,
    category: options.category,
    brand,
    shop_id: shopId,
    price,
    keywords,
    attributes: { 类型: options.category, ...options.attributes },
    rank_weight: rankWeight ?? options.rank_weight ?? 20,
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
  ["Apple AirPods Pro 2 无线降噪耳机", "Apple", 1899, ["耳机", "降噪", "无线降噪耳机"]],
  ["华为 FreeBuds Pro 3 真无线耳机", "华为", 1499, ["耳机", "降噪", "无线降噪耳机"]],
  ["小米 Buds 5 Pro 蓝牙耳机", "小米", 999, ["耳机", "蓝牙", "无线降噪耳机"]],
  ["三星 Galaxy Buds3 Pro", "三星", 1299, ["耳机", "蓝牙", "无线降噪耳机"]],
  ["漫步者 NeoBuds Pro 2", "漫步者", 899, ["耳机", "降噪", "无线降噪耳机"]],
  ["索尼 WF-1000XM5 降噪豆", "索尼", 1999, ["耳机", "降噪", "降噪豆"]],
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

const EXTRA_ACCESSORY_SEEDS: ProductSeed[] = [
  { title: "机械键盘 键帽 复古配色 PBT 热升华", category: "配件", brand: "键设局", price: 129, keywords: ["机械键盘", "键帽"], attributes: { 子类: "键帽" }, rank_weight: 60 },
  { title: "机械键盘 清洁软胶刷套装", category: "配件", brand: "清洁大师", price: 19, keywords: ["机械键盘", "清洁软胶刷", "键盘清洁"], attributes: { 子类: "清洁工具" }, rank_weight: 58 },
  { title: "机械键盘 硅胶防尘保护膜", category: "配件", brand: "极客配件", price: 39, keywords: ["机械键盘", "防尘膜"], attributes: { 子类: "键盘配件" }, rank_weight: 56 },
  { title: "机械键盘 键帽拔取器 清洁工具", category: "配件", brand: "极客配件", price: 25, keywords: ["机械键盘", "拔键器"], attributes: { 子类: "键盘配件" }, rank_weight: 54 },
  { title: "桌面理线器 磁吸收纳夹", category: "配件", brand: "绿联", price: 29, keywords: ["理线器", "桌面收纳"], attributes: { 子类: "桌面配件" }, rank_weight: 22 },
  { title: "磨砂防窥手机膜 通用款", category: "配件", brand: "闪魔", price: 35, keywords: ["手机膜", "防窥膜"], attributes: { 子类: "保护膜" }, rank_weight: 22 },
  { title: "磁吸手机指环支架", category: "配件", brand: "图拉斯", price: 79, keywords: ["手机支架", "指环支架"], attributes: { 子类: "支架" }, rank_weight: 22 },
  { title: "无线蓝牙自拍杆 便携款", category: "配件", brand: "倍思", price: 99, keywords: ["自拍杆", "蓝牙"], attributes: { 子类: "拍摄配件" }, rank_weight: 22 },
  { title: "USB-C 转 HDMI 扩展坞", category: "配件", brand: "绿联", price: 199, keywords: ["扩展坞", "usb-c"], attributes: { 子类: "扩展坞" }, rank_weight: 22 },
  { title: "笔记本电脑支架 铝合金折叠", category: "配件", brand: "图拉斯", price: 149, keywords: ["电脑支架", "笔记本"], attributes: { 子类: "支架" }, rank_weight: 22 },
  { title: "无线耳机收纳硬壳包", category: "配件", brand: "倍思", price: 49, keywords: ["耳机收纳", "收纳包"], attributes: { 子类: "收纳" }, rank_weight: 22 },
  { title: "智能手环 替换硅胶表带", category: "配件", brand: "小米", price: 39, keywords: ["表带", "手环配件"], attributes: { 子类: "表带" }, rank_weight: 22 },
  { title: "充电器收纳盒 旅行便携", category: "配件", brand: "品胜", price: 45, keywords: ["收纳盒", "旅行"], attributes: { 子类: "收纳" }, rank_weight: 22 },
  { title: "键盘腕托 记忆棉人体工学", category: "配件", brand: "Keychron", price: 89, keywords: ["腕托", "键盘配件"], attributes: { 子类: "腕托" }, rank_weight: 22 },
  { title: "电竞鼠标垫 加大加厚", category: "配件", brand: "雷蛇", price: 99, keywords: ["鼠标垫", "电竞"], attributes: { 子类: "鼠标垫" }, rank_weight: 22 },
  { title: "迷你手机补光灯 三档色温", category: "配件", brand: "倍思", price: 59, keywords: ["补光灯", "直播"], attributes: { 子类: "补光灯" }, rank_weight: 22 },
];

const accessories = build("accessory", [
  ...simpleSeeds(SCREEN_PROTECTOR_ROWS, { category: "配件", attributes: { 子类: "保护膜" }, rank_weight: 25 }),
  ...simpleSeeds(CHARGER_ROWS, { category: "配件", attributes: { 子类: "充电器" }, rank_weight: 20 }),
  ...simpleSeeds(CABLE_ROWS, { category: "配件", attributes: { 子类: "数据线" }, rank_weight: 20 }),
  ...simpleSeeds(EARBUD_ROWS, { category: "配件", attributes: { 子类: "耳机" }, rank_weight: 20 }),
  ...simpleSeeds(POWERBANK_ROWS, { category: "配件", attributes: { 子类: "充电宝" }, rank_weight: 20 }),
  ...simpleSeeds(STAND_ROWS, { category: "配件", attributes: { 子类: "支架" }, rank_weight: 20 }),
  ...EXTRA_ACCESSORY_SEEDS,
]);

// Keywords are ordered so that no concatenation ever yields the planted
// zero-result phrase `防晒冰袖男`.
const SLEEVE_ROWS: SimpleRow[] = [
  ["男士防晒冰袖 夏季户外骑行护臂 UPF50+", "骆驼", 39, ["冰袖", "防晒", "男士"]],
  ["男士防晒冰袖 冰丝凉感袖套", "蕉下", 49, ["冰袖", "防晒", "男士"]],
  ["男士防晒冰袖 开车骑行护臂", "南极人", 29, ["冰袖", "防晒", "男士"]],
  ["男士冰丝冰袖 透气速干 户外防晒", "探路者", 45, ["冰袖", "防晒", "男士"]],
  ["男士防晒冰袖 高弹力运动护臂", "李宁", 35, ["冰袖", "防晒", "男士"]],
  ["男士防晒冰袖 钓鱼徒步防紫外线", "迪卡侬", 39, ["冰袖", "防晒", "男士"]],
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

const CHILDREN_SUN_ROWS: SimpleRow[] = [
  ["儿童防晒衣 冰丝透气 UPF50+", "蕉下", 129, ["儿童防晒衣", "防晒衣", "儿童"]],
  ["儿童防晒衣 轻薄防晒外套", "巴拉巴拉", 99, ["儿童防晒衣", "防晒衣", "儿童"]],
  ["儿童防晒衣 连帽防晒衫", "安踏", 119, ["儿童防晒衣", "防晒衣", "儿童"]],
  ["儿童防晒衣 冰丝凉感运动款", "李宁", 139, ["儿童防晒衣", "防晒衣", "儿童"]],
  ["儿童轻薄透气防晒皮肤衣 UPF50+", "蕉下", 109, ["儿童防晒衣", "防晒皮肤衣", "防晒衣", "儿童"]],
  ["儿童防晒衣 印花卡通款", "巴布豆", 79, ["儿童防晒衣", "防晒衣", "儿童"]],
  ["儿童防晒衣 UPF50+ 亲子款", "蕉下", 159, ["儿童防晒衣", "防晒衣", "亲子"]],
  ["儿童防晒衣 夏季防晒皮肤衣", "优衣库", 129, ["儿童防晒衣", "防晒皮肤衣", "防晒衣", "儿童"]],
];

const JACKET_ROWS: SimpleRow[] = [
  ["冲锋衣三合一 防水防风 户外", "探路者", 1099, ["冲锋衣三合一", "冲锋衣", "户外"]],
  ["冲锋衣三合一 可拆卸内胆 男款", "骆驼", 799, ["冲锋衣三合一", "冲锋衣", "户外"]],
  ["冲锋衣三合一 防风防雨 女款", "迪卡侬", 699, ["冲锋衣三合一", "冲锋衣", "户外"]],
  ["冲锋衣三合一 摇粒绒内胆", "探路者", 899, ["冲锋衣三合一", "冲锋衣", "户外"]],
  ["冲锋衣三合一 户外徒步款", "凯乐石", 1299, ["冲锋衣三合一", "冲锋衣", "户外"]],
  ["冲锋衣三合一 加厚保暖", "安踏", 599, ["冲锋衣三合一", "冲锋衣", "户外"]],
];

const clothing = build("clothing", [
  ...simpleSeeds(SLEEVE_ROWS, { category: "服饰", attributes: { 子类: "冰袖" } }),
  ...simpleSeeds(TSHIRT_ROWS, { category: "服饰", attributes: { 子类: "T恤" } }),
  ...simpleSeeds(DRESS_ROWS, { category: "服饰", attributes: { 子类: "连衣裙" } }),
  ...simpleSeeds(JEANS_ROWS, { category: "服饰", attributes: { 子类: "牛仔裤" } }),
  ...simpleSeeds(COAT_ROWS, { category: "服饰", attributes: { 子类: "外套" } }),
  ...simpleSeeds(SHIRT_ROWS, { category: "服饰", attributes: { 子类: "衬衫" } }),
  ...simpleSeeds(CHILDREN_SUN_ROWS, { category: "服饰", attributes: { 子类: "儿童防晒衣" } }),
  ...simpleSeeds(JACKET_ROWS, { category: "服饰", attributes: { 子类: "冲锋衣" } }),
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

const SUNSCREEN_SPRAY_ROWS: SimpleRow[] = [
  ["防晒喷雾 SPF50+ 轻薄防水 150ml", "安热沙", 168, ["防晒喷雾", "防晒霜", "防晒"]],
  ["清透防晒喷雾 敏感肌适用 100ml", "理肤泉", 189, ["防晒喷雾", "防晒", "敏感肌"]],
  ["儿童防晒喷雾 SPF50 温和", "贝亲", 99, ["防晒喷雾", "儿童防晒", "防晒"]],
  ["定妆防晒喷雾 水感清爽", "兰蔻", 329, ["防晒喷雾", "防晒", "定妆"]],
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
  ...simpleSeeds(CREAM_ROWS, { category: "美妆", attributes: { 子类: "面霜" } }),
  ...simpleSeeds(LIPSTICK_ROWS, { category: "美妆", attributes: { 子类: "口红" } }),
  ...simpleSeeds(SUNSCREEN_ROWS, { category: "美妆", attributes: { 子类: "防晒" } }),
  ...simpleSeeds(SUNSCREEN_SPRAY_ROWS, { category: "美妆", attributes: { 子类: "防晒喷雾" } }),
  ...simpleSeeds(MASK_ROWS, { category: "美妆", attributes: { 子类: "面膜" } }),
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

const ERGONOMIC_CHAIR_ROWS: SimpleRow[] = [
  ["人体工学椅 办公椅 网布可躺", "西昊", 899, ["人体工学椅", "工学椅", "办公椅"]],
  ["人体工学椅 家用电脑椅 护腰", "永艺", 699, ["人体工学椅", "工学椅", "电脑椅"]],
  ["人体工学椅 护腰人体工学办公椅", "黑白调", 799, ["人体工学椅", "工学椅", "办公椅"]],
  ["人体工学椅 网布透气 久坐", "网易严选", 1099, ["人体工学椅", "工学椅", "久坐"]],
  ["人体工学椅 带头枕脚托", "保友", 1899, ["人体工学椅", "工学椅", "头枕"]],
  ["人体工学椅 儿童学习椅", "护童", 1299, ["人体工学椅", "学习椅"]],
];

const INDUCTION_PAN_ROWS: SimpleRow[] = [
  ["不粘锅电磁炉通用 炒锅 32cm", "苏泊尔", 199, ["不粘锅电磁炉通用", "不粘锅", "炒锅"]],
  ["不粘锅电磁炉通用 煎锅 28cm", "爱仕达", 159, ["不粘锅电磁炉通用", "不粘锅", "煎锅"]],
  ["不粘锅电磁炉通用 平底锅 26cm", "炊大皇", 129, ["不粘锅电磁炉通用", "不粘锅", "平底锅"]],
  ["不粘锅电磁炉通用 雪平锅 20cm", "康巴赫", 269, ["不粘锅电磁炉通用", "不粘锅", "雪平锅"]],
];

const EXTRA_HOME_ROWS: SimpleRow[] = [
  ["除湿机 家用静音 20L", "德业", 1399, ["除湿机", "除湿"]],
  ["扫地机器人 扫拖一体", "科沃斯", 2299, ["扫地机器人", "清洁"]],
];

const home = build("home", [
  ...simpleSeeds(HOME_ROWS, { category: "家居", attributes: { 类目: "家居" } }),
  ...simpleSeeds(ERGONOMIC_CHAIR_ROWS, { category: "家居", attributes: { 类目: "家居" } }),
  ...simpleSeeds(INDUCTION_PAN_ROWS, { category: "家居", attributes: { 类目: "家居" } }),
  ...simpleSeeds(EXTRA_HOME_ROWS, { category: "家居", attributes: { 类目: "家居" } }),
]);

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

const COFFEE_FILTER_ROWS: SimpleRow[] = [
  ["手冲咖啡滤纸 锥形 100片", "泰摩", 29, ["咖啡滤纸", "手冲咖啡"]],
  ["手冲咖啡滤纸 蛋糕杯 60片", "哈里欧", 39, ["咖啡滤纸", "手冲咖啡"]],
  ["手冲咖啡滤纸 原木浆 40片", "三顿半", 32, ["咖啡滤纸", "手冲咖啡"]],
  ["手冲咖啡滤纸 挂耳便携装", "隅田川", 25, ["咖啡滤纸", "挂耳咖啡"]],
];

const DRIP_COFFEE_ROWS: SimpleRow[] = [
  ["挂耳咖啡 精品拼配 10包", "三顿半", 89, ["挂耳咖啡", "咖啡"]],
  ["冷萃咖啡液 12条装", "永璞", 99, ["冷萃咖啡", "咖啡"]],
];

const food = build("food", [
  ...simpleSeeds(FOOD_ROWS, { category: "食品", attributes: { 类目: "食品" } }),
  ...simpleSeeds(COFFEE_FILTER_ROWS, { category: "食品", attributes: { 类目: "食品" } }),
  ...simpleSeeds(DRIP_COFFEE_ROWS, { category: "食品", attributes: { 类目: "食品" } }),
]);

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

const HEADPHONE_ROWS: SimpleRow[] = [
  ["索尼 WH-1000XM5 无线降噪耳机", "索尼", 2299, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["索尼 ULT WEAR 无线降噪耳机", "索尼", 1899, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["索尼 WH-CH720N 无线降噪耳机", "索尼", 999, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["Apple AirPods Max 无线降噪耳机", "Apple", 4399, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["华为 FreeBuds Studio 无线降噪耳机", "华为", 1999, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["Bose QuietComfort Ultra 无线降噪耳机", "Bose", 2999, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["漫步者 W820NB 无线降噪耳机", "漫步者", 399, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["Apple Beats Studio Pro 蓝牙降噪耳机", "Apple", 2899, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["华为 FreeBuds 6i 蓝牙降噪耳机", "华为", 599, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
  ["小米 Buds 5 无线降噪耳机", "小米", 699, ["无线降噪耳机", "蓝牙降噪", "降噪耳机", "耳机"]],
];

const KEYBOARD_ROWS: SimpleRow[] = [
  ["罗技 MX Mechanical 机械键盘 无线", "罗技", 899, ["机械键盘", "键盘", "无线键盘"]],
  ["Keychron K8 机械键盘 热插拔 87键", "Keychron", 699, ["机械键盘", "键盘", "热插拔"]],
  ["雷蛇 黑寡妇V4 机械键盘 绿轴", "雷蛇", 1099, ["机械键盘", "键盘", "游戏键盘"]],
  ["Keychron Q1 机械键盘 客制化 75%", "Keychron", 1299, ["机械键盘", "键盘", "客制化"]],
  ["樱桃 MX3.0S 机械键盘 无钢红轴", "樱桃", 699, ["机械键盘", "键盘", "红轴"]],
  ["达尔优 A98 机械键盘 三模", "达尔优", 499, ["机械键盘", "键盘", "三模"]],
  ["腹灵 FL980 机械键盘 三模热插拔", "腹灵", 399, ["机械键盘", "键盘", "三模"]],
  ["杜伽 K320 机械键盘 樱桃银轴", "杜伽", 549, ["机械键盘", "键盘", "银轴"]],
  ["IQUNIX F97 机械键盘 铝坨坨", "IQUNIX", 1599, ["机械键盘", "键盘", "铝合金"]],
];

const SPEAKER_ROWS: SimpleRow[] = [
  ["JBL Charge 6 蓝牙音箱 便携防水", "JBL", 1299, ["蓝牙音箱", "音箱", "蓝牙"]],
  ["Bose SoundLink Flex 蓝牙音箱", "Bose", 1399, ["蓝牙音箱", "音箱", "蓝牙"]],
  ["小米 小爱音箱 蓝牙音箱 智能", "小米", 299, ["蓝牙音箱", "音箱", "智能音箱"]],
];

const CAMERA_ROWS: SimpleRow[] = [
  ["索尼 微单相机 Alpha 7C II 套机", "索尼", 16999, ["索尼微单相机", "微单相机", "相机"]],
  ["索尼 微单相机 ZV-E10 II 入门", "索尼", 6999, ["索尼微单相机", "微单相机", "相机"]],
];

const PERIPHERAL_ROWS: SimpleRow[] = [
  ["罗技 Lift 人体工学垂直鼠标", "罗技", 599, ["人体工学鼠标", "垂直鼠标", "鼠标"]],
  ["罗技 MX Vertical 人体工学鼠标", "罗技", 799, ["人体工学鼠标", "垂直鼠标", "鼠标"]],
  ["罗技 ERGO K860 人体工学无线键盘", "罗技", 1099, ["人体工学键盘", "键盘", "无线键盘"]],
  ["微软 Surface 人体工学键盘", "微软", 999, ["人体工学键盘", "键盘", "无线键盘"]],
  ["AOC 便携显示器 15.6英寸 1080P", "AOC", 1299, ["便携显示器", "显示器"]],
  ["雕塑家 便携显示器 14英寸 2.5K", "雕塑家", 1599, ["便携显示器", "显示器"]],
  ["三星 T7 移动固态硬盘 1TB", "三星", 899, ["移动固态硬盘", "固态硬盘", "便携存储"]],
  ["闪迪 E61 移动固态硬盘 1TB", "闪迪", 799, ["移动固态硬盘", "固态硬盘", "便携存储"]],
];

const digital = build("digital", [
  ...simpleSeeds(DIGITAL_ROWS, { category: "数码", attributes: { 类目: "数码" } }),
  ...simpleSeeds(HEADPHONE_ROWS, { category: "数码", attributes: { 类目: "数码", 子类: "耳机" }, rank_weight: 25 }),
  ...simpleSeeds(KEYBOARD_ROWS, { category: "数码", attributes: { 类目: "数码", 子类: "键盘" }, rank_weight: 25 }),
  ...simpleSeeds(SPEAKER_ROWS, { category: "数码", attributes: { 类目: "数码", 子类: "音箱" } }),
  ...simpleSeeds(CAMERA_ROWS, { category: "数码", attributes: { 类目: "数码", 子类: "相机" } }),
  ...simpleSeeds(PERIPHERAL_ROWS, { category: "数码", attributes: { 类目: "数码", 子类: "外设" } }),
]);

const COFFEE_MACHINE_SEEDS: ProductSeed[] = [
  { title: "德龙 De'Longhi 全自动意式浓缩咖啡机 ECAM220.22", category: "家电", brand: "De'Longhi", price: 3299, keywords: ["咖啡机", "意式咖啡机", "德龙咖啡机", "德龙意式咖啡机", "全自动咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 30 },
  { title: "德龙 De'Longhi 胶囊咖啡机 EN85", category: "家电", brand: "De'Longhi", price: 899, keywords: ["咖啡机", "胶囊咖啡机", "德龙咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 25 },
  { title: "德龙 De'Longhi 半自动意式咖啡机 EC685", category: "家电", brand: "De'Longhi", price: 1499, keywords: ["咖啡机", "意式咖啡机", "德龙咖啡机", "德龙意式咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 25 },
  { title: "飞利浦 全自动意式咖啡机 HD7762", category: "家电", brand: "飞利浦", price: 2499, keywords: ["咖啡机", "意式咖啡机", "全自动咖啡机", "飞利浦咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 25 },
  { title: "飞利浦 胶囊咖啡机 L'OR", category: "家电", brand: "飞利浦", price: 999, keywords: ["咖啡机", "胶囊咖啡机", "飞利浦咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 25 },
  { title: "柏翠 意式咖啡机 PE3690", category: "家电", brand: "柏翠", price: 799, keywords: ["咖啡机", "意式咖啡机", "柏翠咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 20 },
  { title: "柏翠 胶囊咖啡机 PE3180", category: "家电", brand: "柏翠", price: 399, keywords: ["咖啡机", "胶囊咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 20 },
  { title: "小米 米家胶囊咖啡机 S1", category: "家电", brand: "小米", price: 399, keywords: ["咖啡机", "胶囊咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 20 },
  { title: "小米 米家意式半自动咖啡机", category: "家电", brand: "小米", price: 599, keywords: ["咖啡机", "意式咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 20 },
  { title: "德龙 De'Longhi 全自动咖啡机 家用研磨一体", category: "家电", brand: "De'Longhi", price: 5999, keywords: ["咖啡机", "全自动咖啡机", "意式咖啡机", "德龙咖啡机"], attributes: { 子类: "咖啡机" }, rank_weight: 30 },
];

const KETTLE_ROWS: SimpleRow[] = [
  ["便携烧水壶 折叠 600ml", "美的", 129, ["便携烧水壶", "烧水壶", "折叠水壶"]],
  ["便携烧水壶 恒温调奶 500ml", "小熊", 159, ["便携烧水壶", "烧水壶", "恒温"]],
  ["便携烧水壶 316不锈钢 800ml", "苏泊尔", 189, ["便携烧水壶", "烧水壶"]],
  ["便携烧水壶 旅行折叠 800ml", "九阳", 139, ["便携烧水壶", "烧水壶", "旅行"]],
  ["便携烧水壶 无线加热杯", "摩飞", 299, ["便携烧水壶", "加热杯", "烧水壶"]],
  ["便携烧水壶 烧水保温一体", "膳魔师", 249, ["便携烧水壶", "保温杯", "烧水壶"]],
];

const HUMIDIFIER_ROWS: SimpleRow[] = [
  ["静音加湿器卧室 4L 大容量", "小米", 199, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
  ["静音加湿器卧室 恒湿净化", "飞利浦", 499, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
  ["静音加湿器卧室 母婴适用", "小熊", 169, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
  ["静音加湿器卧室 上加水 5L", "美的", 229, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
  ["静音加湿器卧室 无雾蒸发式", "舒乐氏", 599, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
  ["静音加湿器卧室 桌面迷你", "摩飞", 149, ["静音加湿器卧室", "静音加湿器", "加湿器"]],
];

const MASSAGER_ROWS: SimpleRow[] = [
  ["颈椎按摩仪 恒温热敷 4D", "SKG", 499, ["颈椎按摩仪", "按摩仪", "颈椎"]],
  ["颈椎按摩仪 脉冲护颈", "倍轻松", 399, ["颈椎按摩仪", "按摩仪", "护颈"]],
  ["颈椎按摩仪 肩颈揉捏", "奥克斯", 299, ["颈椎按摩仪", "按摩仪", "肩颈"]],
  ["颈椎按摩仪 便携护颈仪", "健得乐", 259, ["颈椎按摩仪", "按摩仪", "便携"]],
  ["颈椎按摩仪 石墨烯热敷", "SKG", 699, ["颈椎按摩仪", "按摩仪", "热敷"]],
  ["颈椎按摩仪 全身可用", "南极人", 199, ["颈椎按摩仪", "按摩仪", "全身"]],
];

const SMALL_APPLIANCE_ROWS: SimpleRow[] = [
  ["空气炸锅 可视窗口 5L", "美的", 399, ["空气炸锅", "厨房电器"]],
  ["电饭煲 球釜内胆 4L", "苏泊尔", 499, ["电饭煲", "厨房电器"]],
  ["即热式饮水机 台式", "小米", 299, ["饮水机", "即热"]],
  ["养生壶 玻璃煮茶器", "小熊", 199, ["养生壶", "煮茶器"]],
];

const appliances = build("appliance", [
  ...COFFEE_MACHINE_SEEDS,
  ...simpleSeeds(KETTLE_ROWS, { category: "家电", attributes: { 子类: "烧水壶" } }),
  ...simpleSeeds(HUMIDIFIER_ROWS, { category: "家电", attributes: { 子类: "加湿器" } }),
  ...simpleSeeds(MASSAGER_ROWS, { category: "家电", attributes: { 子类: "按摩仪" } }),
  ...simpleSeeds(SMALL_APPLIANCE_ROWS, { category: "家电", attributes: { 子类: "厨房电器" } }),
]);

const CAMPING_LIGHT_ROWS: SimpleRow[] = [
  ["户外露营灯 充电式氛围灯", "牧高笛", 89, ["露营灯", "氛围灯", "户外"]],
  ["户外露营灯 便携折叠灯", "探路者", 79, ["露营灯", "折叠灯", "户外"]],
  ["户外露营灯 复古马灯 充电款", "骆驼", 99, ["露营灯", "马灯", "户外"]],
  ["户外露营灯 超长续航 营地灯", "迪卡侬", 119, ["露营灯", "营地灯", "户外"]],
  ["户外露营灯 太阳能充电", "牧高笛", 129, ["露营灯", "太阳能", "户外"]],
  ["户外露营灯 磁吸多功能", "探路者", 69, ["露营灯", "磁吸", "户外"]],
  ["户外露营灯 伸缩提灯", "骆驼", 109, ["露营灯", "提灯", "户外"]],
  ["户外露营灯 防水应急灯", "迪卡侬", 89, ["露营灯", "应急灯", "户外"]],
];

const TENT_ACCESSORY_SEEDS: ProductSeed[] = [
  { title: "户外露营灯 帐篷支架配件", category: "户外", brand: "牧高笛", price: 39, keywords: ["户外露营灯", "帐篷支架配件", "帐篷配件"], attributes: { 子类: "照明配件" }, rank_weight: 58 },
  { title: "户外露营灯 天幕帐篷支架配件", category: "户外", brand: "牧高笛", price: 49, keywords: ["户外露营灯", "帐篷配件", "天幕配件"], attributes: { 子类: "照明配件" }, rank_weight: 57 },
  { title: "户外露营灯 地钉收纳配件", category: "户外", brand: "探路者", price: 29, keywords: ["户外露营灯", "帐篷配件", "地钉"], attributes: { 子类: "照明配件" }, rank_weight: 56 },
  { title: "户外露营灯 挂钩支架配件", category: "户外", brand: "骆驼", price: 19, keywords: ["户外露营灯", "帐篷配件", "挂钩"], attributes: { 子类: "照明配件" }, rank_weight: 55 },
];

const TENT_ROWS: SimpleRow[] = [
  ["露营帐篷 3-4人 速开", "牧高笛", 499, ["露营帐篷", "帐篷", "露营"]],
  ["露营帐篷 户外防雨 2人", "探路者", 399, ["露营帐篷", "帐篷", "防雨"]],
  ["露营帐篷 自动速开 5-8人", "骆驼", 699, ["露营帐篷", "帐篷", "速开"]],
  ["露营帐篷 轻量徒步 1人", "迪卡侬", 399, ["露营帐篷", "帐篷", "徒步"]],
];

const CAMP_CHAIR_ROWS: SimpleRow[] = [
  ["户外折叠椅 便携露营椅", "牧高笛", 129, ["折叠椅", "露营椅", "户外"]],
  ["户外折叠椅 月亮椅 加宽", "探路者", 159, ["折叠椅", "月亮椅", "户外"]],
  ["户外折叠椅 克米特椅", "骆驼", 199, ["折叠椅", "克米特椅", "户外"]],
  ["户外折叠椅 轻量钓鱼椅", "迪卡侬", 99, ["折叠椅", "钓鱼椅", "户外"]],
];

const TREKKING_POLE_ROWS: SimpleRow[] = [
  ["登山杖 碳纤维 超轻", "探路者", 199, ["登山杖", "徒步", "户外"]],
  ["登山杖 铝合金 伸缩", "牧高笛", 99, ["登山杖", "徒步", "户外"]],
  ["登山杖 外锁 一对装", "迪卡侬", 149, ["登山杖", "徒步", "户外"]],
];

const OUTDOOR_EXTRA_ROWS: SimpleRow[] = [
  ["户外天幕 防晒防雨 8人", "牧高笛", 399, ["天幕", "户外", "遮阳"]],
  ["户外便携炉具 卡式炉", "骆驼", 199, ["卡式炉", "户外", "炉具"]],
  ["露营睡袋 冬季加厚", "探路者", 259, ["睡袋", "露营"]],
];

const outdoor = build("outdoor", [
  ...simpleSeeds(CAMPING_LIGHT_ROWS, { category: "户外", attributes: { 子类: "露营灯" } }),
  ...TENT_ACCESSORY_SEEDS,
  ...simpleSeeds(TENT_ROWS, { category: "户外", attributes: { 子类: "帐篷" } }),
  ...simpleSeeds(CAMP_CHAIR_ROWS, { category: "户外", attributes: { 子类: "折叠椅" } }),
  ...simpleSeeds(TREKKING_POLE_ROWS, { category: "户外", attributes: { 子类: "登山杖" } }),
  ...simpleSeeds(OUTDOOR_EXTRA_ROWS, { category: "户外", attributes: { 子类: "露营装备" } }),
]);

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

const RUNNING_SHOE_ROWS: SimpleRow[] = [
  ["运动跑鞋男 缓震透气 轻便", "安踏", 399, ["运动跑鞋男", "跑鞋", "运动鞋"]],
  ["运动跑鞋男 回弹竞速训练", "李宁", 499, ["运动跑鞋男", "跑鞋", "运动鞋"]],
  ["运动跑鞋男 网面透气 日常慢跑", "耐克", 699, ["运动跑鞋男", "跑鞋", "运动鞋"], "shop_sports_specialty"],
  ["运动跑鞋男 稳定支撑 大体重", "亚瑟士", 799, ["运动跑鞋男", "跑鞋", "运动鞋"]],
  ["运动跑鞋男 春季新款 防滑", "特步", 329, ["运动跑鞋男", "跑鞋", "运动鞋"], "shop_sports_specialty"],
  ["运动跑鞋男 碳板竞速", "361°", 899, ["运动跑鞋男", "跑鞋", "运动鞋"]],
];

const YOGA_MAT_ROWS: SimpleRow[] = [
  ["折叠瑜伽垫加厚 防滑 10mm", "Keep", 159, ["折叠瑜伽垫加厚", "瑜伽垫", "加厚"]],
  ["折叠瑜伽垫加厚 便携 TPE", "匹克", 129, ["折叠瑜伽垫加厚", "瑜伽垫", "便携"]],
  ["折叠瑜伽垫加厚 初学者 8mm", "李宁", 119, ["折叠瑜伽垫加厚", "瑜伽垫", "初学者"]],
  ["折叠瑜伽垫加厚 双面防滑", "迪卡侬", 139, ["折叠瑜伽垫加厚", "瑜伽垫", "防滑"]],
];

const SPORTS_EXTRA_ROWS: SimpleRow[] = [
  ["跑步护膝 运动护具", "保而防", 299, ["护膝", "运动护具"]],
  ["速干运动毛巾 吸汗", "迪卡侬", 49, ["运动毛巾", "速干"]],
];

const sports = build("sports", [
  ...simpleSeeds(SPORTS_ROWS, { category: "运动", attributes: { 类目: "运动" } }),
  ...simpleSeeds(RUNNING_SHOE_ROWS, { category: "运动", attributes: { 类目: "运动", 子类: "跑鞋" } }),
  ...simpleSeeds(YOGA_MAT_ROWS, { category: "运动", attributes: { 类目: "运动", 子类: "瑜伽垫" } }),
  ...simpleSeeds(SPORTS_EXTRA_ROWS, { category: "运动", attributes: { 类目: "运动" } }),
]);

const BABY_ROWS: SimpleRow[] = [
  ["婴儿纸尿裤 L码 100片", "帮宝适", 189, ["纸尿裤", "母婴"]],
  ["婴儿奶粉 3段 800g", "爱他美", 328, ["奶粉", "母婴"]],
  ["儿童安全座椅 0-12岁", "好孩子", 1299, ["安全座椅", "母婴"]],
  ["婴儿湿巾 80抽 6包", "babycare", 79, ["湿巾", "母婴"]],
  ["宝宝辅食米粉 250g", "嘉宝", 68, ["辅食", "母婴"]],
  ["儿童保温杯 500ml", "膳魔师", 199, ["保温杯", "儿童"]],
];

const BALANCE_BIKE_ROWS: SimpleRow[] = [
  ["儿童平衡车三岁 无脚踏滑步车", "永久", 299, ["儿童平衡车三岁", "儿童平衡车", "平衡车"]],
  ["儿童平衡车三岁 轻量铝合金", "凤凰", 399, ["儿童平衡车三岁", "儿童平衡车", "平衡车"]],
  ["儿童平衡车三岁 可调节座椅", "好孩子", 349, ["儿童平衡车三岁", "儿童平衡车", "平衡车"]],
  ["儿童平衡车三岁 防滑轮", "飞鸽", 269, ["儿童平衡车三岁", "儿童平衡车", "平衡车"]],
];

const BABY_SUN_SEEDS: ProductSeed[] = [
  { title: "儿童防晒衣 冰丝空调衫 薄款", category: "母婴", brand: "贝贝怡", price: 79, keywords: ["儿童防晒衣", "防晒衣", "儿童"], attributes: { 子类: "儿童防晒衣" }, rank_weight: 55 },
  { title: "儿童防晒衣 防晒连帽外套", category: "母婴", brand: "好孩子", price: 109, keywords: ["儿童防晒衣", "防晒衣", "儿童"], attributes: { 子类: "儿童防晒衣" }, rank_weight: 56 },
  { title: "儿童防晒衣 透气速干款", category: "母婴", brand: "巴布豆", price: 69, keywords: ["儿童防晒衣", "防晒衣", "儿童"], attributes: { 子类: "儿童防晒衣" }, rank_weight: 57 },
  { title: "儿童防晒衣 亲子防晒衫", category: "母婴", brand: "巴拉巴拉", price: 99, keywords: ["儿童防晒衣", "防晒衣", "儿童"], attributes: { 子类: "儿童防晒衣" }, rank_weight: 58 },
];

const baby = build("baby", [
  ...simpleSeeds(BABY_ROWS, { category: "母婴", attributes: { 类目: "母婴" } }),
  ...simpleSeeds(BALANCE_BIKE_ROWS, { category: "母婴", attributes: { 类目: "母婴" } }),
  ...BABY_SUN_SEEDS,
]);

const BACKPACK_ROWS: SimpleRow[] = [
  ["旅行双肩包防盗 大容量 15.6英寸", "途简单", 199, ["旅行双肩包防盗", "双肩包", "防盗"]],
  ["旅行双肩包防盗 商务通勤 USB", "瑞士军刀", 269, ["旅行双肩包防盗", "双肩包", "商务"]],
  ["旅行双肩包防盗 轻便防泼水", "小米", 129, ["旅行双肩包防盗", "双肩包", "轻便"]],
  ["旅行双肩包防盗 女款简约", "90分", 179, ["旅行双肩包防盗", "双肩包", "女款"]],
  ["旅行双肩包防盗 户外徒步", "探路者", 329, ["旅行双肩包防盗", "双肩包", "户外"]],
  ["旅行双肩包防盗 出差登机", "新秀丽", 499, ["旅行双肩包防盗", "双肩包", "登机"]],
];

const CARRY_ON_ROWS: SimpleRow[] = [
  ["登机箱 20寸 万向轮 密码锁", "新秀丽", 699, ["登机箱", "行李箱", "20寸"]],
  ["登机箱 20寸 铝框 PC", "90分", 399, ["登机箱", "行李箱", "铝框"]],
  ["登机箱 18寸 轻便便携", "小米", 299, ["登机箱", "行李箱", "轻便"]],
  ["登机箱 22寸 静音轮", "美旅", 359, ["登机箱", "行李箱", "静音轮"]],
];

const bags = build("bag", [
  ...simpleSeeds(BACKPACK_ROWS, { category: "箱包", attributes: { 类目: "箱包" } }),
  ...simpleSeeds(CARRY_ON_ROWS, { category: "箱包", attributes: { 类目: "箱包" } }),
]);

/** Planted violation SKUs; the global blocklist demo bans these ids. */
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
    keywords: ["违禁测试词", "测试样品", "敏感样品"],
    attributes: { 用途: "黑名单测试" },
  },
  {
    title: "高仿蓝牙耳机 违规测试样品",
    category: "违禁测试类目",
    brand: "测试品牌",
    shop_id: "shop_violation_test",
    price: 199,
    keywords: ["高仿耳机", "低价蓝牙耳机", "高仿", "耳机"],
    attributes: { 用途: "黑名单测试" },
  },
  {
    title: "低价蓝牙耳机 刷单测试样品",
    category: "违禁测试类目",
    brand: "测试品牌",
    shop_id: "shop_violation_test",
    price: 99,
    keywords: ["高仿耳机", "低价蓝牙耳机", "低价", "蓝牙耳机"],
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
  ...appliances,
  ...outdoor,
  ...bags,
  ...violations,
]);

export function getDemoCatalog(): readonly DemoProduct[] {
  return catalog;
}

export function getDemoProduct(itemId: string): DemoProduct | undefined {
  return catalog.find((product) => product.item_id === itemId);
}

export function findDemoProductsByKeyword(keyword: string): readonly DemoProduct[] {
  const normalized = keyword.trim().toLowerCase();
  if (!normalized) return [];
  return catalog.filter(
    (product) =>
      product.title.toLowerCase().includes(normalized) ||
      product.keywords.some((entry) => entry.toLowerCase().includes(normalized)),
  );
}

function pickSku(label: string, predicate: (product: DemoProduct) => boolean): string {
  const found = catalog.find(predicate);
  if (!found) throw new Error(`demo-v2 catalog is missing featured SKU: ${label}`);
  return found.item_id;
}

/** Stable featured SKUs shared by the API demo seed and tests. */
export const DEMO_SKUS = Object.freeze({
  phone16Pro: pickSku(
    "phone16Pro",
    (product) => product.category === "手机" && product.title.startsWith("Apple iPhone 16 Pro "),
  ),
  phone16ProMax: pickSku(
    "phone16ProMax",
    (product) => product.category === "手机" && product.title.startsWith("Apple iPhone 16 Pro Max "),
  ),
  iphoneCase: pickSku(
    "iphoneCase",
    (product) => product.category === "配件" && product.title.includes("iPhone16 Pro 手机壳"),
  ),
  sunSleeveMen: pickSku(
    "sunSleeveMen",
    (product) => product.category === "服饰" && product.title.includes("男士防晒冰袖"),
  ),
  childrenSunJacket: pickSku(
    "childrenSunJacket",
    (product) => product.category === "服饰" && product.title.startsWith("儿童防晒衣 冰丝透气"),
  ),
  childrenSunSkin: pickSku(
    "childrenSunSkin",
    (product) => product.category === "服饰" && product.title.includes("防晒皮肤衣"),
  ),
  jacket3in1: pickSku(
    "jacket3in1",
    (product) => product.category === "服饰" && product.title.startsWith("冲锋衣三合一 防水防风"),
  ),
  mechanicalKeyboardHero: pickSku(
    "mechanicalKeyboardHero",
    (product) => product.category === "数码" && product.title.includes("机械键盘 87键"),
  ),
  mechanicalKeyboardKeycap: pickSku(
    "mechanicalKeyboardKeycap",
    (product) => product.category === "配件" && product.title.includes("机械键盘 键帽"),
  ),
  mechanicalKeyboardBrush: pickSku(
    "mechanicalKeyboardBrush",
    (product) => product.category === "配件" && product.title.includes("清洁软胶刷"),
  ),
  noiseHeadphoneHero: pickSku(
    "noiseHeadphoneHero",
    (product) => product.category === "数码" && product.title.includes("索尼 WH-1000XM5 无线降噪耳机"),
  ),
  noiseBudsSony: pickSku(
    "noiseBudsSony",
    (product) => product.category === "配件" && product.title.includes("WF-1000XM5 降噪豆"),
  ),
  campingLightHero: pickSku(
    "campingLightHero",
    (product) => product.category === "户外" && product.title.startsWith("户外露营灯 充电式氛围灯"),
  ),
  tentAccessory: pickSku(
    "tentAccessory",
    (product) => product.category === "户外" && product.title.includes("帐篷支架配件"),
  ),
  delonghiCoffeeHero: pickSku(
    "delonghiCoffeeHero",
    (product) => product.category === "家电" && product.title.includes("全自动意式浓缩咖啡机"),
  ),
  philipsCoffeeHero: pickSku(
    "philipsCoffeeHero",
    (product) => product.category === "家电" && product.title.includes("飞利浦 全自动意式咖啡机"),
  ),
  ergonomicChairHero: pickSku(
    "ergonomicChairHero",
    (product) => product.category === "家居" && product.title.startsWith("人体工学椅"),
  ),
  runningShoeHero: pickSku(
    "runningShoeHero",
    (product) => product.category === "运动" && product.title.startsWith("运动跑鞋男"),
  ),
  violationQueryA: "sku_violation_001",
  violationQueryB: "sku_violation_002",
  fakeEarphoneA: "sku_violation_003",
  fakeEarphoneB: "sku_violation_004",
});
