# MusicArch

把歌单变成一面可以拖动、搜索和展开的唱片墙。支持手写 JSON 和 NeriPlayer V5 归档，可生成静态站点。浏览曲库无需数据库或播放服务器。

![MusicArch 收藏站实景，左侧是歌单海报，右侧是可展开的封面墙](docs/wall.jpg)

上图来自实际运行的收藏站，仅作界面展示。仓库提供 60 首虚构曲目、三张示例歌单、程序生成的封面和模拟统计，不含截图中的曲库文件、音频或歌词。

## 两分钟看效果

准备 Node.js 22 或更新版本，在仓库根目录运行

```sh
npm ci
npm run dev
```

打开终端显示的本地地址。拖动海报墙，单击封面展开卡片，再点「详情」查看播放页。右下角可以切换歌单、搜索曲目、查看队列和统计，也可以调整倾斜角度、染色和明暗主题。演示模式不请求外部封面、音频或歌词。

```sh
npm run build
npm run preview
```

默认构建输出到 `dist/`。即使已经导入过自己的曲库，这两个命令仍然只会构建和预览演示版。

## 换成自己的收藏

导入和审计使用 Python 3.10+。可将 `.env.example` 复制为 `.env.local` 设置站名、初始歌单、部署路径和源码地址。所有 `VITE_*` 变量都按公开信息处理，勿放入密钥或登录凭据。

### 方式一 · 手写 JSON

新建 `private/collection.json`，按下方格式填写有权公开的曲目信息。示例中的编号是格式占位符，使用前请换成自己的平台编号。网易云的 `id` 是歌曲编号，Bilibili 的 `id` 是数字稿件编号，还需填写视频的 `bvid` 和分 P 的 `cid`。

```json
{
  "playlists": [
    {
      "name": "沿海列车",
      "tracks": [
        { "source": "netease", "id": "1001", "title": "纸上群岛", "artist": "南岸观测站", "durationMs": 180000 },
        { "source": "bilibili", "id": "42", "bvid": "BV0000000000", "cid": "2", "title": "雾中投影", "artist": "纸月实验室" }
      ]
    }
  ]
}
```

```sh
python3 scripts/build_data.py --collection private/collection.json --keep-playlist-names
npm run build:library
npm run preview:library
```

支持可选的 `album` 和 `coverUrl`。封面只保留指定平台图片域名下不含凭据和查询参数的地址，缺失时使用占位图。多个歌单可共用曲目。若要接入其他数据源，可实现与 [JSON 适配器](scripts/collection.py) 相同的转换，或按 [前端类型](src/types/music.ts) 生成下述三个文件。

### 方式二 · NeriPlayer V5

将原始归档保留在项目外。解码需要 Python 3.14+ 的标准库 Zstandard 支持、Python 包 `zstandard` 或系统命令 `zstd` 三者之一。读取 V5（`NPSYNC05`、schema 1）的 manifest 及其引用的压缩分块，校验基线和补丁。旧版协议或缺失的补丁会导致导入失败。

```sh
python3 scripts/build_data.py --backup-dir /path/to/snapshot --playlist "沿海列车"
npm run build:library
npm run preview:library
```

把路径和歌单名换成自己的值。可重复指定 `--playlist`，同名歌单都会被选中。省略时导入全部受支持的未删除歌单。导入失败时请先修复输入再构建，旧的输出文件可能仍然存在。

| 可选参数 | 效果 |
| --- | --- |
| `--keep-playlist-names` | 保留原歌单名。默认使用“歌单 01”等编号，重新分配歌单 ID |
| `--include-stats` | 导出与已选曲名和歌手匹配的累计排行、按日和按月统计。同名同歌手的不同版本可能共享统计 |
| `--online` | 向第三方平台查询曲目可用性和同录音候选，可能发送平台编号、标题、歌手及时长。默认离线导入 |
| `--prev-catalog .site/library/catalog.json` | 在线导入时复用已有曲目的探测结果。匹配缓存保存在本地 `.cache/` |

### 发布前检查

导入写入 `.site/library/`，其中 `catalog.json` 是曲目与歌单，`stats.json` 是统计，`meta.json` 是构建日期与计数。原始设备信息、文件位置、同步记录、归档提交号与歌词不属于输出字段。默认关闭收听统计，也不采用自定义曲名、歌手和封面字段。

**个人版的 `dist-library/` 包含可下载的明文曲库。** 即使隐藏歌单名，曲目、歌手、专辑、平台编号、歌单关系和封面地址仍可识别收藏内容。请人工检查三个 JSON 文件和页面。自动审计会检查文件范围、字段和常见敏感模式，无法识别所有自由文本中的隐私。

构建通过后，只将选定的 `dist/` 或 `dist-library/` 交给静态网站托管服务。默认使用相对路径，也可设置 `VITE_BASE_PATH=/music/`。仓库的 CI 只运行合成数据测试与演示构建，不访问私有仓库，不部署个人站点。

## 播放与歌词

个人版支持网易云公开外链和可选的 Bilibili 播放服务。详情页支持逐字、双语歌词和封面取色。可播放性取决于来源、地区、授权与网络。匹配器会排除翻唱、现场和改编等常见不同版本，但结果仍可能有误。

离线导入只控制构建过程。浏览个人站点可能访问第三方封面、音频和歌词服务（含 LRCLIB），并发送曲目元数据。服务配置及本地运行方式见 [播放服务说明](playback-service/README.md)。

## 开发与许可

- `npm test` 运行合成 V5 归档、匹配、隐私和服务接口测试。V5 测试需要上述 Zstandard 支持。
- `npm run typecheck` 检查 TypeScript。先运行 `npm run build`，再用 `npm run audit:site` 审计演示版。个人版构建已包含审计。
- [海报墙](src/wall) 管理布局与重排，[播放器](src/lib/playerEngine.ts) 管理队列和音源，[数据加载器](src/lib/dataLoader.ts) 按需读取统计。

MusicArch 代码按 [GNU AGPL-3.0](LICENSE) 开源。海报墙、播放界面及歌词相关代码改编自 [Folia](https://github.com/chthollyphile/folia-major)。详见 [署名与改动说明](NOTICE.md)。发布修改版时，请将 `VITE_SOURCE_URL` 指向访问者可以获取该版本对应源码的公开地址，并保留许可和署名。

截图仅用于说明界面，截图中的第三方封面、音乐和歌词等内容不在代码许可范围内。
