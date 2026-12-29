#!/usr/bin/env python3
"""Login-free Bilibili video search, multi-P lookup, HTML5 embed verification,
and strict same-recording matcher modeled after NeriPlayer's fallback resolver.
"""

from __future__ import annotations

import html
import http.cookiejar
import json
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, List, Optional, Tuple

UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)

MIN_ACCEPT_SCORE = 82
MAX_SEARCH_CANDIDATES = 8
MAX_FALLBACKS_PER_TRACK = 3

# Traditional -> Simplified Chinese characters frequently encountered in track/artist names
_TC_TO_SC = str.maketrans(
    {
        "陳": "陈", "嫺": "娴", "靜": "静", "結": "结", "義": "义", "華": "华",
        "麗": "丽", "夢": "梦", "愛": "爱", "樂": "乐", "聲": "声", "國": "国",
        "網": "网", "煙": "烟", "討": "讨", "厭": "厌", "歡": "欢", "關": "关",
        "於": "于", "豔": "艳", "龍": "龙", "綠": "绿", "損": "损", "贈": "赠",
        "說": "说", "聽": "听", "錄": "录", "專": "专", "輯": "辑", "質": "质",
        "無": "无", "寶": "宝", "與": "与", "為": "为", "這": "这", "還": "还",
        "開": "开", "門": "门", "問": "问", "題": "题", "單": "单", "雙": "双",
        "點": "点", "線": "线", "電": "电", "影": "影", "視": "视", "頻": "频",
        "唱": "唱", "詞": "词", "曲": "曲", "張": "张", "懸": "悬", "楊": "杨",
        "許": "许", "陳": "陈", "黃": "黄", "劉": "刘", "趙": "赵", "周": "周",
        "吳": "吴", "鄭": "郑", "孫": "孙", "馬": "马", "朱": "朱", "胡": "胡",
        "林": "林", "郭": "郭", "何": "何", "羅": "罗", "梁": "梁", "宋": "宋",
        "謝": "谢", "韓": "韩", "唐": "唐", "馮": "冯", "於": "于", "董": "董",
        "蕭": "萧", "程": "程", "曹": "曹", "袁": "袁", "鄧": "邓", "傅": "傅",
        "沈": "沈", "曾": "曾", "彭": "彭", "呂": "吕", "蘇": "苏", "盧": "卢",
        "蔣": "蒋", "蔡": "蔡", "賈": "贾", "丁": "丁", "魏": "魏", "薛": "薛",
        "葉": "叶", "閻": "阎", "余": "余", "潘": "潘", "杜": "杜", "戴": "戴",
        "夏": "夏", "鍾": "钟", "汪": "汪", "田": "田", "任": "任", "姜": "姜",
        "范": "范", "方": "方", "石": "石", "姚": "姚", "譚": "谭", "廖": "廖",
        "鄒": "邹", "熊": "熊", "金": "金", "陸": "陆", "郝": "郝", "孔": "孔",
        "白": "白", "崔": "崔", "康": "康", "毛": "毛", "邱": "邱", "秦": "秦",
        "江": "江", "史": "史", "顧": "顾", "侯": "侯", "邵": "邵", "孟": "孟",
        "龍": "龙", "萬": "万", "段": "段", "雷": "雷", "錢": "钱", "湯": "汤",
        "尹": "尹", "黎": "黎", "易": "易", "常": "常", "武": "武", "喬": "乔",
        "賀": "贺", "賴": "赖", "龔": "龚", "文": "文", "龐": "庞", "樊": "樊",
        "蘭": "兰", "殷": "殷", "施": "施", "陶": "陶", "洪": "洪", "翟": "翟",
        "安": "安", "顏": "颜", "倪": "倪", "嚴": "严", "牛": "牛", "溫": "温",
        "蘆": "芦", "季": "季", "俞": "俞", "章": "章", "魯": "鲁", "葛": "葛",
        "韋": "韦", "申": "申", "尤": "尤", "畢": "毕", "聶": "聂", "叢": "丛",
        "齊": "齐", "莊": "庄", "歐": "欧", "陽": "阳", "藍": "蓝", "夢": "梦",
        "臺": "台", "灣": "湾", "亞": "亚", "洲": "洲", "廣": "广", "東": "东",
        "北": "北", "京": "京", "海": "海", "南": "南", "風": "风", "雲": "云",
        "雨": "雨", "雪": "雪", "飛": "飞", "機": "机", "車": "车", "船": "船",
        "長": "长", "短": "短", "高": "高", "低": "低", "遠": "远", "近": "近",
        "來": "来", "去": "去", "進": "进", "出": "出", "見": "见", "聞": "闻",
        "動": "动", "靜": "静", "變": "变", "化": "化", "實": "实", "體": "体",
        "會": "会", "學": "学", "習": "习", "寫": "写", "讀": "读", "畫": "画",
        "書": "书", "詩": "诗", "譜": "谱", "態": "态", "筆": "笔", "揚": "扬", "譯": "译", "歌": "歌", "舞": "舞", "戲": "戏", "劇": "剧",
        "節": "节", "奏": "奏", "調": "调", "音": "音", "響": "响", "場": "场",
        "館": "馆", "廳": "厅", "室": "室", "處": "处", "號": "号", "碼": "码",
        "時": "时", "間": "间", "年": "年", "月": "月", "日": "日", "天": "天",
        "燈": "灯", "籠": "笼", "紅": "红", "藍": "蓝", "黃": "黄", "白": "白",
        "黑": "黑", "灰": "灰", "金": "金", "銀": "银", "鐵": "铁", "銅": "铜",
        "淚": "泪", "笑": "笑", "哭": "哭", "傷": "伤", "痛": "痛", "難": "难",
        "過": "过", "錯": "错", "對": "对", "真": "真", "假": "假", "空": "空",
        "滿": "满", "終": "终", "始": "始", "歸": "归", "離": "离", "別": "别",
        "戀": "恋", "情": "情", "緣": "缘", "歲": "岁", "記": "记", "憶": "忆",
        "懷": "怀", "想": "想", "思": "思", "念": "念", "願": "愿", "望": "望",
        "經": "经", "歷": "历", "旅": "旅", "行": "行", "遊": "游", "玩": "玩",
        "買": "买", "賣": "卖", "給": "给", "送": "送", "收": "收", "藏": "藏",
        "裝": "装", "備": "备", "製": "制", "作": "作", "發": "发", "佈": "布",
        "傳": "传", "統": "统", "現": "现", "代": "代", "古": "古", "舊": "旧",
        "新": "新", "極": "极", "點": "点", "優": "优", "良": "良", "壞": "坏",
        "總": "总", "結": "结", "從": "从", "裏": "里", "裡": "里", "邊": "边",
        "側": "侧", "面": "面", "頭": "头", "尾": "尾", "背": "背", "心": "心",
        "眼": "眼", "睛": "睛", "耳": "耳", "朵": "朵", "嘴": "嘴", "唇": "唇",
        "手": "手", "腳": "脚", "步": "步", "聲": "声", "氣": "气", "息": "息",
        "光": "光", "影": "影", "色": "色", "彩": "彩", "味": "味", "道": "道",
        "誰": "谁", "麼": "么", "為": "为", "與": "与", "讓": "让", "把": "把",
        "將": "将", "該": "该", "應": "应", "當": "当", "須": "须", "要": "要",
        "能": "能", "夠": "够", "可": "可", "以": "以", "及": "及", "和": "和",
        "與": "与", "或": "或", "但": "但", "卻": "却", "雖": "虽", "然": "然",
        "因": "因", "果": "果", "所": "所", "如": "如", "若": "若", "則": "则",
        "就": "就", "只": "只", "僅": "仅", "都": "都", "全": "全", "各": "各",
        "每": "每", "某": "某", "這": "这", "那": "那", "哪": "哪", "幾": "几",
        "多": "多", "少": "少", "很": "很", "更": "更", "最": "最", "非": "非",
        "常": "常", "太": "太", "真": "真", "好": "好", "壞": "坏", "美": "美",
        "醜": "丑", "善": "善", "惡": "恶", "快": "快", "慢": "慢", "早": "早",
        "晚": "晚", "輕": "轻", "重": "重", "冷": "冷", "熱": "热", "暖": "暖",
        "涼": "凉", "強": "强", "弱": "弱", "硬": "硬", "軟": "软", "清": "清",
        "濁": "浊", "明": "明", "暗": "暗", "亮": "亮", "滅": "灭", "醒": "醒",
        "睡": "睡", "夢": "梦", "生": "生", "死": "死", "活": "活", "病": "病",
        "老": "老", "少": "少", "男": "男", "女": "女", "父": "父", "母": "母",
        "兄": "兄", "弟": "弟", "姊": "姐", "妹": "妹", "朋": "朋", "友": "友",
        "敵": "敌", "人": "人", "們": "们", "個": "个", "隻": "只", "條": "条",
        "張": "张", "首": "首", "段": "段", "篇": "篇", "章": "章", "頁": "页",
        "版": "版", "種": "种", "類": "类", "樣": "样", "件": "件", "事": "事",
        "物": "物", "東": "东", "西": "西", "南": "南", "北": "北", "中": "中",
        "內": "内", "外": "外", "上": "上", "下": "下", "左": "左", "右": "右",
        "前": "前", "後": "后", "旁": "旁", "間": "间", "頂": "顶", "底": "底",
        "角": "角", "度": "度", "層": "层", "級": "级", "階": "阶", "段": "段",
        "獨": "独", "孤": "孤", "單": "单", "寂": "寂", "寞": "寞", "靜": "静",
        "鬧": "闹", "喧": "喧", "嘩": "哗", "安": "安", "穩": "稳", "亂": "乱",
        "雜": "杂", "純": "纯", "淨": "净", "潔": "洁", "髒": "脏", "污": "污",
        "染": "染", "洗": "洗", "刷": "刷", "擦": "擦", "拭": "拭", "掃": "扫",
        "除": "除", "減": "减", "增": "增", "加": "加", "乘": "乘", "分": "分",
        "合": "合", "併": "并", "拆": "拆", "散": "散", "聚": "聚", "集": "集",
        "選": "选", "擇": "择", "挑": "挑", "揀": "拣", "丟": "丢", "棄": "弃",
        "留": "留", "存": "存", "保": "保", "護": "护", "守": "守", "衛": "卫",
        "攻": "攻", "擊": "击", "打": "打", "拍": "拍", "敲": "敲", "彈": "弹",
        "吹": "吹", "拉": "拉", "扯": "扯", "推": "推", "擋": "挡", "攔": "拦",
        "擁": "拥", "抱": "抱", "牽": "牵", "掛": "挂", "放": "放", "置": "置",
        "擺": "摆", "設": "设", "計": "计", "算": "算", "數": "数", "量": "量",
        "測": "测", "試": "试", "驗": "验", "證": "证", "實": "实", "確": "确",
        "認": "认", "識": "识", "知": "知", "曉": "晓", "懂": "懂", "悟": "悟",
        "解": "解", "釋": "释", "明": "明", "白": "白", "糊": "糊", "塗": "涂",
        "迷": "迷", "惑": "惑", "疑": "疑", "問": "问", "答": "答", "覆": "复",
        "回": "回", "返": "返", "轉": "转", "彎": "弯", "折": "折", "曲": "曲",
        "直": "直", "斜": "斜", "正": "正", "反": "反", "順": "顺", "逆": "逆",
        "對": "对", "錯": "错", "贏": "赢", "輸": "输", "勝": "胜", "敗": "败",
        "成": "成", "功": "功", "失": "失", "望": "望", "希": "希", "盼": "盼",
        "等": "等", "待": "待", "迎": "迎", "接": "接", "送": "送", "別": "别",
        "歡": "欢", "樂": "乐", "喜": "喜", "悅": "悦", "悲": "悲", "哀": "哀",
        "愁": "愁", "悶": "闷", "怒": "怒", "氣": "气", "恨": "恨", "怨": "怨",
        "怕": "怕", "驚": "惊", "恐": "恐", "懼": "惧", "羞": "羞", "愧": "愧",
        "驕": "骄", "傲": "傲", "謙": "谦", "虛": "虚", "誠": "诚", "懇": "恳",
        "忠": "忠", "信": "信", "義": "义", "禮": "礼", "智": "智", "勇": "勇",
        "敢": "敢", "堅": "坚", "強": "强", "毅": "毅", "恆": "恒", "久": "久",
        "永": "永", "遠": "远", "暫": "暂", "瞬": "瞬", "間": "间", "刻": "刻",
        "鐘": "钟", "秒": "秒", "分": "分", "時": "时", "日": "日", "夜": "夜",
        "晨": "晨", "昏": "昏", "曉": "晓", "暮": "暮", "春": "春", "夏": "夏",
        "秋": "秋", "冬": "冬", "寒": "寒", "暑": "暑", "霜": "霜", "露": "露",
        "霧": "雾", "雷": "雷", "電": "电", "虹": "虹", "霞": "霞", "星": "星",
        "辰": "辰", "宇": "宇", "宙": "宙", "世": "世", "界": "界", "地": "地",
        "球": "球", "山": "山", "河": "河", "湖": "湖", "海": "海", "洋": "洋",
        "江": "江", "溪": "溪", "泉": "泉", "瀑": "瀑", "布": "布", "島": "岛",
        "嶼": "屿", "岸": "岸", "灘": "滩", "沙": "沙", "漠": "漠", "林": "林",
        "森": "森", "樹": "树", "木": "木", "花": "花", "草": "草", "葉": "叶",
        "根": "根", "枝": "枝", "幹": "干", "果": "果", "實": "实", "種": "种",
        "鳥": "鸟", "獸": "兽", "魚": "鱼", "蟲": "虫", "蝶": "蝶", "蜂": "蜂",
        "貓": "猫", "狗": "狗", "馬": "马", "牛": "牛", "羊": "羊", "豬": "猪",
        "雞": "鸡", "鴨": "鸭", "鵝": "鹅", "鶴": "鹤", "鳳": "凤", "凰": "凰",
        "龍": "龙", "虎": "虎", "獅": "狮", "象": "象", "狼": "狼", "狐": "狐",
        "狸": "狸", "兔": "兔", "鼠": "鼠", "蛇": "蛇", "龜": "龟", "鯨": "鲸",
        "鯊": "鲨", "鷹": "鹰", "鴿": "鸽", "燕": "燕", "雀": "雀", "烏": "乌",
        "鴉": "鸦", "鷗": "鸥", "雁": "雁",
        "贈": "赠", "宿": "宿", "敵": "敌", "淺": "浅", "淺": "浅", "琪": "琪",
        "詩": "诗", "綺": "绮", "貞": "贞", "榮": "荣", "浩": "浩", "奕": "奕",
        "迅": "迅", "嵩": "嵩", "凝": "凝", "靜": "静", "培": "培", "安": "安",
        "征": "征", "戰": "战", "韻": "韵", "腳": "脚",
    }
)

# Negative keywords indicating a DIFFERENT recording, cover, live, remix, tab, or commentary
_NEG_PHRASES_MULTI = (
    "music festival",
    "first take",
    "tiny desk",
    "music box",
    "off vocal",
    "vocaloid",
    "sped up",
    "dj 版",
    "dj版",
    "ai 翻",
    "ai翻唱",
    "ai 翻唱",
    "ai 版",
    "ai版",
    "sv 翻",
    "sv翻唱",
    "百万豪装",
    "百万级录音棚",
    "录音棚听",
    "录音棚大声听",
    "黑胶试听",
    "音箱试听",
    "耳机评测",
    "柏林之声",
    "人声分离",
    "阿卡贝拉",
    "自弹自唱",
    "吉他谱",
    "贝斯谱",
    "架子鼓",
    "音乐节",
    "演唱会",
    "音乐会",
    "场外版",
    "弹唱现场",
    "我是歌手",
    "声生不息",
    "天赐的声音",
    "蒙面唱将",
    "好声音",
    "男声版",
    "女声版",
    "原唱：",
    "原唱:",
    "唱 k",
    "唱k",
    "ニコカラ",
)

_NEG_KEYWORDS_CJK = (
    "现场", "巡演", "直拍", "饭拍", "歌切", "跨年", "晚会", "春晚", "综艺",
    "翻唱", "翻奏", "弹唱", "吉他版", "钢琴版", "钢琴", "尤克里里",
    "指弹", "古筝", "二胡", "唢呐", "小提琴", "大提琴", "萨克斯",
    "口琴", "八音盒", "鼓谱", "琴谱", "简谱", "五线谱", "编配", "伴奏", "纯音乐",
    "消音", "混音", "串烧", "电音版", "鬼畜", "调教", "升调", "降调",
    "变速", "加速版", "慢放", "环绕", "重录", "重制", "翻自", "译改", "填翻", "填词",
    "开箱", "反应", "乐评", "解说", "解读", "解析", "韵脚", "教学", "教程",
    "扒带", "扒谱", "盘点", "排行", "安利", "试听", "音响", "磁带机", "录音笔", "扬声器",
    "光遇", "客单", "剪辑", "混剪", "踩点", "预告", "花絮", "采访", "访谈",
)

_NEG_WORDS_ASCII = (
    "live", "fancam", "unplugged", "cover", "piano", "guitar", "ukulele",
    "violin", "cello", "drum", "drums", "bass", "instrumental", "karaoke",
    "ktv", "acapella", "remix", "dj", "mashup", "nightcore", "slowed",
    "reverb", "8d", "unboxing", "reaction", "vlog", "mad", "amv", "demo",
)

_COMPILATION_HINTS = ("合集", "串烧", "歌单", "精选集", "100首", "50首", "连播")
_MV_HINTS = ("mv", "official mv", "official music video", "official video", "music video", "官方mv", "音乐录影带")
_STUDIO_POSITIVE_HINTS = (
    "无损", "hi-res", "hires", "flac", "官方音频", "official audio", "官方版", "歌词版", "动态歌词",
)


def normalize_text(value: str) -> str:
    """Normalize text via NFKC, lowercase, TC->SC mapping, and whitespace cleanup."""
    if not value:
        return ""
    s = unicodedata.normalize("NFKC", value).lower().translate(_TC_TO_SC)
    # Insert boundary spaces between CJK and ASCII alphanumerics for clean tokenization
    s = re.sub(r"([\u4e00-\u9fff\u3040-\u30ff])([a-z0-9])", r"\1 \2", s)
    s = re.sub(r"([a-z0-9])([\u4e00-\u9fff\u3040-\u30ff])", r"\1 \2", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def compact_text(value: str) -> str:
    """Return normalized alphanumeric/CJK-only string with no separators."""
    norm = normalize_text(value)
    return re.sub(r"[^\w\u4e00-\u9fff\u3040-\u30ff]+", "", norm, flags=re.UNICODE).replace("_", "")


def clean_song_title(title: str) -> str:
    """Strip outer quote brackets and trailing soundtrack/movie parentheticals."""
    s = unicodedata.normalize("NFKC", title or "").strip()
    s = re.sub(r"^[『「【《]+|[』」】》]+$", "", s).strip()
    # Strip trailing parentheticals like `(From "Example" Soundtrack)` or `（电影《...》主题曲）`
    stripped = re.sub(r"\s*[\(\[（【](?:from |feat\.|ft\.|电影|电视|动画|片尾|片头|插曲|主题曲).*?[\)\]）】]\s*$", "", s, flags=re.IGNORECASE)
    if stripped.strip():
        s = stripped.strip()
    # Strip trailing ASCII emoticon suffixes such as `:))`
    s = re.sub(r"\s*[:;]-?\)+$", "", s).strip()
    return s


def clean_artist_tokens(artist: str) -> List[str]:
    """Extract normalized artist tokens (handling multi-artist `/`, `,`, `、`, `&`, and quotes/brackets)."""
    if not artist:
        return []
    raw_parts = re.split(r"\s*(?:/|,|、|&|feat\.|ft\.|×|x)\s*", unicodedata.normalize("NFKC", artist), flags=re.IGNORECASE)
    tokens: List[str] = []
    seen = set()
    for part in raw_parts:
        cleaned = re.sub(r"[『「【】《》()（）\"']+", "", part).strip()
        norm = normalize_text(cleaned)
        if not norm:
            continue
        if norm not in seen:
            seen.add(norm)
            tokens.append(norm)
        # Also split mixed CJK+ASCII like `示例组合XYZ` -> `示例组合`, `xyz`
        for sub in norm.split():
            if len(sub) >= 2 and sub not in seen:
                seen.add(sub)
                tokens.append(sub)
    return tokens


def duration_filter_for_bili(duration_ms: int) -> int:
    sec = duration_ms // 1000
    if sec <= 0:
        return 0
    if sec < 10 * 60:
        return 1
    if sec < 30 * 60:
        return 2
    if sec < 60 * 60:
        return 3
    return 4


def parse_bili_duration_sec(value: object) -> int:
    if isinstance(value, (int, float)):
        return max(0, int(value))
    text = str(value or "").strip()
    if not text:
        return 0
    if text.isdigit():
        return int(text)
    parts = [int(p) for p in text.split(":") if p.isdigit()]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0


def strip_html_tags(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", text or "")).strip()


def _has_ascii_word(norm_haystack: str, word: str) -> bool:
    return bool(re.search(rf"(?<![a-z0-9]){re.escape(word)}(?![a-z0-9])", norm_haystack))


def has_negative_recording_signal(
    candidate_text: str,
    song_title: str,
    song_artist: str,
    allow_compilation: bool = False,
) -> Optional[str]:
    """Return matched negative signal name if candidate is not the same studio/MV recording."""
    cand_norm = normalize_text(candidate_text)
    orig_norm = normalize_text(f"{song_title} {song_artist}")

    for phrase in _NEG_PHRASES_MULTI:
        if phrase in cand_norm and phrase not in orig_norm:
            return phrase
    for kw in _NEG_KEYWORDS_CJK:
        if kw in cand_norm and kw not in orig_norm:
            return kw
    for word in _NEG_WORDS_ASCII:
        if _has_ascii_word(cand_norm, word) and not _has_ascii_word(orig_norm, word):
            return word
    # Reject explicit `[AI...]` / `【AI...】` synthetic voice covers unless original includes AI
    cand_nfkc = unicodedata.normalize("NFKC", candidate_text).lower()
    if re.search(r"[\[\(【（]\s*ai[\s\u4e00-\u9fff]", cand_nfkc) and not _has_ascii_word(orig_norm, "ai"):
        return "ai"
    if not allow_compilation:
        for hint in _COMPILATION_HINTS:
            if hint in cand_norm and hint not in orig_norm:
                return hint
    return None


def is_mv_text(text: str) -> bool:
    norm = normalize_text(text)
    for hint in _MV_HINTS:
        if hint.isascii() and " " not in hint:
            if _has_ascii_word(norm, hint):
                return True
        elif hint in norm:
            return True
    return False


def _title_matches(song_title: str, candidate_title: str, candidate_part: str = "") -> Tuple[bool, int]:
    """Check strict title match; handles single-character titles like `等` safely."""
    clean = clean_song_title(song_title)
    comp_full = compact_text(song_title)
    comp_clean = compact_text(clean)
    target_comp = comp_clean if len(comp_clean) >= 1 else comp_full
    if not target_comp:
        return False, 0

    part_norm = normalize_text(candidate_part)
    title_norm = normalize_text(candidate_title)
    combined_norm = f"{part_norm} {title_norm}".strip()
    comp_combined = compact_text(combined_norm)
    comp_part = compact_text(candidate_part)

    # Single-character title (e.g. `等`) MUST match bounded delimiters or exact part title
    if len(target_comp) == 1:
        ch = re.escape(target_comp)
        if comp_part == target_comp:
            return True, 60
        bounded_pat = (
            rf"(?:[《「『【\[(\s\-—_]|^){ch}(?:[》」』】\])\s\-—_]|$)"
        )
        raw_combined = normalize_text(f"{candidate_part} {candidate_title}")
        raw_raw = unicodedata.normalize("NFKC", f"{candidate_part} {candidate_title}").lower().translate(_TC_TO_SC)
        if re.search(bounded_pat, raw_raw) or re.search(bounded_pat, raw_combined):
            return True, 55
        return False, 0

    if target_comp in comp_part or target_comp in comp_combined:
        return True, 60

    # Multi-word title token overlap (for Latin/Japanese titles with punctuation variants)
    words = [w for w in re.split(r"[^\w\u4e00-\u9fff\u3040-\u30ff]+", normalize_text(clean)) if len(w) >= 2]
    if len(words) >= 2:
        hits = sum(1 for w in words if (w in combined_norm if not w.isascii() else _has_ascii_word(combined_norm, w)))
        if hits == len(words):
            return True, 50
        if hits >= max(2, int(len(words) * 0.8)):
            return True, 38
    return False, 0


def _artist_matches(song_artist: str, candidate_title: str, uploader: str, desc: str = "", page_part: str = "") -> Tuple[bool, int]:
    tokens = clean_artist_tokens(song_artist)
    if not tokens:
        return True, 10

    meta_text = normalize_text(f"{page_part} {candidate_title} {uploader}")
    desc_norm = normalize_text(desc)

    for tok in tokens:
        is_ascii = tok.isascii()
        if len(tok) <= 4 and is_ascii:
            if _has_ascii_word(meta_text, tok):
                return True, 28
            if desc_norm and _has_ascii_word(desc_norm, tok):
                return True, 18
        else:
            if tok in meta_text:
                return True, 28
            if compact_text(tok) and len(compact_text(tok)) >= 2 and compact_text(tok) in compact_text(meta_text):
                return True, 25
            if desc_norm and tok in desc_norm:
                return True, 18
    return False, 0


def _duration_score(expected_ms: int, cand_sec: int, is_mv: bool) -> Optional[int]:
    """Return duration score or None if candidate duration is outside same-recording tolerance."""
    if expected_ms <= 0 or cand_sec <= 0:
        return 0
    expected_sec = expected_ms / 1000.0
    diff = abs(cand_sec - expected_sec)
    tol = max(25, int(expected_sec * 0.18)) if is_mv else max(12, int(expected_sec * 0.08))
    if diff > tol:
        return None
    if diff <= 3:
        return 30
    if diff <= 8:
        return 25
    if diff <= 15:
        return 16
    return 8


def score_same_recording_page(
    song_title: str,
    song_artist: str,
    expected_duration_ms: int,
    video_title: str,
    uploader: str,
    page_part: str,
    page_duration_sec: int,
    video_desc: str = "",
    is_multi_page: bool = False,
) -> Optional[Tuple[int, bool]]:
    """Score a specific Bilibili video page as a confirmed same-recording match.

    Returns (score, is_mv) or None if disqualified.
    """
    check_text = f"{page_part} {video_title}".strip() if is_multi_page else video_title
    if has_negative_recording_signal(
        check_text,
        song_title,
        song_artist,
        allow_compilation=is_multi_page,
    ):
        return None

    # Also catch explicit cover/live/piano markers in description when title is vague
    if video_desc:
        desc_norm = normalize_text(video_desc[:400])
        orig_norm = normalize_text(f"{song_title} {song_artist}")
        for phrase in ("翻唱：", "翻唱:", "vocal cover", "piano cover", "guitar cover", "现场版", "演唱会"):
            if phrase in desc_norm and phrase not in orig_norm:
                return None

    title_ok, t_score = _title_matches(song_title, video_title, page_part if is_multi_page else "")
    if not title_ok:
        return None

    artist_ok, a_score = _artist_matches(
        song_artist,
        video_title,
        uploader,
        desc=video_desc,
        page_part=page_part if is_multi_page else "",
    )
    if not artist_ok:
        return None

    mv = is_mv_text(check_text)
    d_score = _duration_score(expected_duration_ms, page_duration_sec, is_mv=mv)
    if d_score is None:
        return None

    bonus = 0
    norm_check = normalize_text(check_text)
    if any(h in norm_check for h in _STUDIO_POSITIVE_HINTS):
        bonus += 8
    elif mv:
        bonus += 4

    total = t_score + a_score + d_score + bonus
    if total < MIN_ACCEPT_SCORE:
        return None
    return total, mv


def build_search_queries(song_title: str, song_artist: str) -> List[str]:
    title = unicodedata.normalize("NFKC", song_title or "").strip()
    clean_t = clean_song_title(title)
    artists = clean_artist_tokens(song_artist)
    primary_artist = re.sub(r"[『「【】《》()（）\"']+", "", re.split(r"[/,、&]", song_artist or "")[0]).strip()

    raw_queries = [
        f"{title} {primary_artist} 无损".strip(),
        f"{clean_t} {primary_artist} 无损".strip(),
        f"{title} {primary_artist}".strip(),
        f"{clean_t} {primary_artist}".strip(),
        f"{primary_artist} {clean_t}".strip(),
    ]
    if len(compact_text(clean_t)) >= 2:
        raw_queries.append(clean_t)
    if artists and primary_artist != artists[0]:
        raw_queries.append(f"{clean_t} {artists[0]}".strip())

    queries: List[str] = []
    seen = set()
    for q in raw_queries:
        q_norm = re.sub(r"\s+", " ", q).strip()
        if q_norm and q_norm not in seen:
            seen.add(q_norm)
            queries.append(q_norm)
    return queries


def extract_bvid_from_album(album: str) -> str:
    """Parse NeriPlayer Bilibili album field format `Bilibili|<cid>|<bvid>`."""
    parts = (album or "").split("|")
    if len(parts) >= 3 and re.fullmatch(r"BV[0-9A-Za-z]{10}", parts[2].strip()):
        return parts[2].strip()
    m = re.search(r"(BV[0-9A-Za-z]{10})", album or "")
    return m.group(1) if m else ""


def extract_cid_from_song(album: str, sub_audio_id: str) -> int:
    for raw in (sub_audio_id, (album.split("|")[1] if len((album or "").split("|")) >= 2 else "")):
        raw_s = (raw or "").strip()
        if raw_s.isdigit() and int(raw_s) > 0:
            return int(raw_s)
    return 0


class BiliPublicClient:
    """Anonymous login-free Bilibili HTTP client using buvid3/buvid4 session cookies."""

    def __init__(self, min_interval_sec: float = 0.18, max_waf_streak: int = 3):
        self._min_interval = min_interval_sec
        self._max_waf_streak = max_waf_streak
        self._waf_streak = 0
        self._circuit_open = False
        self._last_req = 0.0
        self._cj = http.cookiejar.CookieJar()
        self._opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self._cj))
        self._cookie_header = ""
        self._view_cache: Dict[str, dict] = {}
        self._playurl_cache: Dict[Tuple[str, int], bool] = {}

    @property
    def circuit_open(self) -> bool:
        return self._circuit_open

    def ensure_session(self) -> None:
        if self._cookie_header or self._circuit_open:
            return
        try:
            self._open("https://www.bilibili.com/", referer="https://www.bilibili.com/")
            spi = self._get_json("https://api.bilibili.com/x/frontend/finger/spi")
            data = spi.get("data") or {}
            b3 = data.get("b_3", "")
            b4 = data.get("b_4", "")
            if b3 or b4:
                self._cookie_header = f"buvid3={b3}; buvid4={b4}"
        except Exception:
            self._cookie_header = ""

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_req
        if elapsed < self._min_interval:
            time.sleep(self._min_interval - elapsed)
        self._last_req = time.monotonic()

    def _open(self, url: str, referer: str = "https://www.bilibili.com/", timeout: int = 8) -> bytes:
        if self._circuit_open:
            raise RuntimeError("Bilibili WAF circuit breaker is open")
        self._throttle()
        headers = {"User-Agent": UA, "Referer": referer}
        if self._cookie_header:
            headers["Cookie"] = self._cookie_header
        req = urllib.request.Request(url, headers=headers)
        with self._opener.open(req, timeout=timeout) as resp:
            return resp.read()

    def _get_json(self, url: str, referer: str = "https://www.bilibili.com/") -> dict:
        if self._circuit_open:
            raise RuntimeError("Bilibili WAF circuit breaker is open")
        for attempt in range(2):
            try:
                raw = self._open(url, referer=referer)
                self._waf_streak = 0
                return json.loads(raw)
            except urllib.error.HTTPError as exc:
                if exc.code in (412, 429):
                    self._waf_streak += 1
                    if self._waf_streak >= self._max_waf_streak:
                        self._circuit_open = True
                        raise
                    if attempt < 1:
                        time.sleep(0.6)
                        continue
                elif exc.code in (502, 503) and attempt < 1:
                    time.sleep(0.6)
                    continue
                raise
            except Exception:
                if attempt < 1:
                    time.sleep(0.5)
                    continue
                raise
        return {}

    def search_videos(self, keyword: str, page: int = 1, duration: int = 0) -> List[dict]:
        self.ensure_session()
        params = {
            "search_type": "video",
            "keyword": keyword,
            "page": page,
            "duration": duration,
        }
        qs = urllib.parse.urlencode(params)
        res = self._get_json(
            f"https://api.bilibili.com/x/web-interface/search/type?{qs}",
            referer="https://search.bilibili.com/",
        )
        if res.get("code") != 0:
            return []
        items = (res.get("data") or {}).get("result") or []
        return [it for it in items if it.get("type") == "video"]

    def get_video_info(self, bvid: str = "", aid: int = 0) -> Optional[dict]:
        cache_key = bvid or f"aid:{aid}"
        if cache_key in self._view_cache:
            return self._view_cache[cache_key]
        self.ensure_session()
        param = f"bvid={urllib.parse.quote(bvid)}" if bvid else f"aid={aid}"
        res = self._get_json(f"https://api.bilibili.com/x/web-interface/view?{param}")
        if res.get("code") != 0:
            return None
        data = res.get("data")
        if not isinstance(data, dict):
            return None
        # Check video state & paywalled flags
        if int(data.get("state", -1)) != 0:
            return None
        rights = data.get("rights") or {}
        if any(int(rights.get(flag, 0)) != 0 for flag in ("pay", "ugc_pay", "arc_pay", "movie", "is_stein_gate")):
            return None
        if data.get("bvid"):
            self._view_cache[data["bvid"]] = data
        if data.get("aid"):
            self._view_cache[f"aid:{data['aid']}"] = data
        return data

    def verify_html5_embed(self, bvid: str, cid: int) -> bool:
        key = (bvid, cid)
        if key in self._playurl_cache:
            return self._playurl_cache[key]
        self.ensure_session()
        url = (
            f"https://api.bilibili.com/x/player/playurl"
            f"?bvid={urllib.parse.quote(bvid)}&cid={cid}&qn=16&fnval=1&platform=html5"
        )
        try:
            res = self._get_json(url, referer="https://player.bilibili.com/")
            pd = res.get("data") or {}
            ok = res.get("code") == 0 and bool(pd.get("durl")) and not bool(pd.get("is_preview"))
        except Exception:
            ok = False
        self._playurl_cache[key] = ok
        return ok


def resolve_native_bilibili(
    client: BiliPublicClient,
    song_title: str,
    album: str,
    audio_id: str,
    sub_audio_id: str,
    song_id: int,
    offline: bool = False,
) -> Optional[dict]:
    """Resolve a native Bilibili library entry to verified embed metadata."""
    bvid = extract_bvid_from_album(album)
    stored_cid = extract_cid_from_song(album, sub_audio_id)
    aid = int(audio_id) if (audio_id or "").isdigit() else (song_id if song_id > 0 else 0)

    if offline:
        if not bvid and aid <= 0:
            return None
        return {
            "bvid": bvid,
            "aid": aid,
            "cid": stored_cid,
            "page": 1,
            "part": song_title,
            "durationSec": 0,
            "uploader": "",
            "embedVerified": False,
        }

    info = client.get_video_info(bvid=bvid, aid=aid)
    if not info:
        return None
    pages = info.get("pages") or []
    if not pages:
        return None

    chosen = None
    if stored_cid > 0:
        chosen = next((p for p in pages if int(p.get("cid", 0)) == stored_cid), None)
    if chosen is None and len(pages) > 1:
        # Try matching page part name to song title
        target_comp = compact_text(song_title)
        chosen = next((p for p in pages if target_comp and target_comp in compact_text(p.get("part", ""))), None)
    if chosen is None:
        chosen = pages[0]

    resolved_bvid = info.get("bvid") or bvid
    cid = int(chosen.get("cid", 0))
    embed_ok = bool(resolved_bvid and cid > 0 and client.verify_html5_embed(resolved_bvid, cid))
    if not embed_ok:
        return None

    return {
        "bvid": resolved_bvid,
        "aid": int(info.get("aid", aid)),
        "cid": cid,
        "page": int(chosen.get("page", 1)),
        "part": chosen.get("part") or info.get("title") or song_title,
        "durationSec": int(chosen.get("duration", 0)),
        "uploader": ((info.get("owner") or {}).get("name") or "").strip(),
        "embedVerified": True,
    }


def match_netease_to_bilibili(
    client: BiliPublicClient,
    song_title: str,
    song_artist: str,
    duration_ms: int,
    max_candidates: int = MAX_FALLBACKS_PER_TRACK,
) -> List[dict]:
    """Search Bilibili anonymously and return up to `max_candidates` verified same-recording matches."""
    queries = build_search_queries(song_title, song_artist)
    dur_filter = duration_filter_for_bili(duration_ms)
    seen_bvids = set()
    pre_scored: List[Tuple[int, dict]] = []

    for q_idx, query in enumerate(queries):
        items = client.search_videos(query, page=1, duration=dur_filter)
        if not items and dur_filter != 0:
            items = client.search_videos(query, page=1, duration=0)

        for it in items:
            bvid = (it.get("bvid") or "").strip()
            if not bvid or bvid in seen_bvids:
                continue
            v_title = strip_html_tags(it.get("title", ""))
            uploader = (it.get("author") or "").strip()
            cand_sec = parse_bili_duration_sec(it.get("duration", 0))
            # Allow compilation-level candidates if duration is longer (multi-P collection)
            is_potential_multip = cand_sec > (duration_ms / 1000.0) * 1.5 and any(
                h in normalize_text(v_title) for h in _COMPILATION_HINTS
            )

            if not is_potential_multip:
                if has_negative_recording_signal(v_title, song_title, song_artist, allow_compilation=False):
                    continue
                t_ok, t_sc = _title_matches(song_title, v_title)
                if not t_ok:
                    continue
                a_ok, a_sc = _artist_matches(song_artist, v_title, uploader, desc=it.get("description", ""))
                if not a_ok:
                    continue
                d_sc = _duration_score(duration_ms, cand_sec, is_mv=is_mv_text(v_title))
                if d_sc is None:
                    continue
                pre_score = t_sc + a_sc + d_sc
            else:
                # Only explore compilation if title or artist appears in compilation title
                a_ok, a_sc = _artist_matches(song_artist, v_title, uploader)
                t_ok, _ = _title_matches(song_title, v_title)
                if not (a_ok or t_ok):
                    continue
                pre_score = 40 + (a_sc if a_ok else 0)

            seen_bvids.add(bvid)
            pre_scored.append((pre_score, it))

        # Stop querying redundant lower-priority queries once we have strong candidates
        if len([p for p in pre_scored if p[0] >= MIN_ACCEPT_SCORE]) >= max_candidates * 2 and q_idx >= 1:
            break

    pre_scored.sort(key=lambda pair: pair[0], reverse=True)
    verified: List[dict] = []
    checked_bvids = set()

    for _, item in pre_scored[: MAX_SEARCH_CANDIDATES * 2]:
        bvid = (item.get("bvid") or "").strip()
        if not bvid or bvid in checked_bvids:
            continue
        checked_bvids.add(bvid)

        info = client.get_video_info(bvid=bvid)
        if not info:
            continue
        v_title = (info.get("title") or "").strip()
        uploader = ((info.get("owner") or {}).get("name") or "").strip()
        v_desc = (info.get("desc") or "").strip()
        pages = info.get("pages") or []
        if not pages:
            continue
        is_multip = len(pages) > 1

        best_page = None
        best_score = -1
        best_mv = False
        for pg in pages:
            cid = int(pg.get("cid", 0))
            if cid <= 0:
                continue
            scored = score_same_recording_page(
                song_title=song_title,
                song_artist=song_artist,
                expected_duration_ms=duration_ms,
                video_title=v_title,
                uploader=uploader,
                page_part=(pg.get("part") or "").strip(),
                page_duration_sec=int(pg.get("duration", 0)),
                video_desc=v_desc,
                is_multi_page=is_multip,
            )
            if scored is None:
                continue
            sc, mv = scored
            if sc > best_score:
                best_score = sc
                best_page = pg
                best_mv = mv

        if best_page is None:
            continue

        cid = int(best_page["cid"])
        if not client.verify_html5_embed(bvid, cid):
            continue

        verified.append(
            {
                "bvid": bvid,
                "aid": int(info.get("aid", 0)),
                "cid": cid,
                "page": int(best_page.get("page", 1)),
                "part": (best_page.get("part") or v_title).strip(),
                "title": v_title,
                "durationSec": int(best_page.get("duration", 0)),
                "uploader": uploader,
                "score": best_score,
                "isMv": best_mv,
            }
        )
        if len(verified) >= max_candidates:
            break

    verified.sort(key=lambda c: c["score"], reverse=True)
    return verified
