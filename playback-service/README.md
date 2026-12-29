# 可选播放服务

在仓库根目录使用 Node.js 22+ 运行。服务默认只监听 `127.0.0.1:8787`，不需要归档、用户 Cookie 或平台账号。

```sh
ALLOWED_ORIGIN=http://localhost:4173 npm run service
```

在根目录的 `.env.local` 填入以下公开端点，重新运行 `npm run build:library` 和 `npm run preview:library`。若预览使用其他端口，请同步调整 `ALLOWED_ORIGIN`。

```dotenv
VITE_PLAYBACK_SERVICE_URL=http://127.0.0.1:8787
```

| 接口 | 功能 |
| --- | --- |
| `GET /health` | 检查服务可用性，不查询第三方 |
| `GET /resolve` | 按标题、歌手和时长查找同录音候选 |
| `GET /lyrics` | 按平台编号或曲目信息查询歌词 |
| `GET` 或 `HEAD /bili-audio` | 按 bvid、cid 请求公开音频，支持 Range |

上线时通过 HTTPS 反向代理转发到本机端口。用 `PORT` 修改监听端口，将 `ALLOWED_ORIGIN` 设为站点来源（包含协议和可选端口，不带路径）。跨域响应头不提供身份验证。请在代理层按需限制访问和请求频率，避免记录包含曲目信息的查询参数。只接入有权使用和提供的内容。

如果同一服务有边缘和直连两个入口，可把边缘地址填入 `VITE_PLAYBACK_SERVICE_URL`，直连地址填入 `VITE_PLAYBACK_DIRECT_URL`。客户端会比较健康检查延迟。不要把凭据写在地址里。演示模式不使用这些服务。
