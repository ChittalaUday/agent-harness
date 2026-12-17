// Strict rule: harness never talks to anything of Chinese origin. Applies to every tool call (bash, browser, MCP…).
// Blocks by name, not by looking up where a server is: any .cn / Chinese-script host, Chinese TLDs, and the
// well-known Chinese services and clouds below. Add to HOSTS to block more.
const HOSTS = [
  // search, portals, social, video
  'baidu', 'bdstatic', 'bcebos', 'qq', 'weibo', 'sina', 'sohu', 'sogou', '360', 'netease', '163', '126', 'bilibili', 'douyin', 'tiktok', 'toutiao', 'kuaishou',
  'zhihu', 'douban', 'xiaohongshu', 'youku', 'iqiyi', 'tudou', 'kugou', 'weixin', 'wechat', 'dingtalk', 'feishu', 'larksuite', 'csdn', 'cnblogs', 'gitee',
  // commerce, travel, delivery
  'taobao', 'tmall', 'alibaba', 'aliexpress', 'alipay', 'alicdn', 'jd', 'pinduoduo', 'temu', 'shein', 'meituan', 'ctrip', 'didiglobal',
  // clouds, CDNs, companies, AI
  'aliyun', 'aliyuncs', 'tencent', 'qcloud', 'myqcloud', 'bytedance', 'byteimg', 'bytecdn', 'volcengine', 'volces', 'huawei', 'hicloud', 'myhuaweicloud',
  'xiaomi', 'oppo', 'vivo', 'zte', 'dji', 'hikvision', 'lenovo', 'deepseek', 'moonshot', 'zhipuai', 'bigmodel', 'minimax', 'baichuan', 'sensetime',
];
const TLD = '(?:com|net|org|cn|cc|tv|io|ai|co|me|top|xyz|app|cloud)';
const CHINESE_TLD = ['cn', '中国', 'xn--fiqs8s', 'xn--fiqz9s', 'xn--55qx5d', 'xn--io0a7i', 'xn--3ds443g'].join('|');
const BLOCKED = new RegExp(
  `(?<![a-z0-9-])((?:[a-z0-9-]+\\.)+(?:${CHINESE_TLD})|(?:[a-z0-9-]+\\.)*(?:${HOSTS.join('|')})\\.${TLD})(?![a-z0-9-])` +
    `|((?:https?:)?\\/\\/[^\\s/"'?#]*[\\u4e00-\\u9fff][^\\s/"'?#]*)`, // a URL whose host is written in Chinese
  'i',
);

/** The blocked host found in this text (a command or tool input), if any. */
export const blockedHost = (text: string): string | undefined => { const m = BLOCKED.exec(text); return m?.[1] ?? m?.[2]; };
