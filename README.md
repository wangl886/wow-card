# wow-card-next

独立的 Next.js Node.js 后端，保留旧服务的 `/api/v1` 路径和 JSON 响应契约。它不会作为 Cloudflare Worker 运行；数据库请求由服务端使用 Cloudflare D1 HTTPS API 发出。

当前保留的接口包括健康检查、卡密生成/试用/登录验证/运行令牌/退出/解绑、卡密管理、创建者卡密列表和管理员登录。积分接口、积分扣减和积分字段读写已移除；只有管理员可以生成卡密，生成记录仍保留 `created_by`。

## 环境变量

复制 `.env.example` 为 `.env.local` 并填写：

- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_D1_DATABASE_ID`
- `CLOUDFLARE_API_TOKEN`：仅授予此 D1 数据库所需的读写权限，只能保存在服务端
- `RUNTIME_SIGNING_PRIVATE_KEY`：与现有客户端公钥配对的 P-256 JWK

不要把 API Token 或签名私钥放进前端、提交到版本库、写入日志或提供给桌面客户端。

## 本地运行

Node.js 20.9 或更新版本：

```sh
npm install
npm run dev
```

将 D1 配置写入 `.env.local`，或在当前 PowerShell 会话设置同名环境变量后，可以先执行只读连通性检查：

```powershell
npm run check:d1
```

该命令只执行 `SELECT 1 AS ok`，不会写入数据库。成功后再启动本地服务，并用 `/health` 和管理员/非管理员请求验证 API 行为。写操作需要 Cloudflare API Token 具备对应的 D1 编辑权限；这个检查本身只需要读取权限。

部署到自管 Node.js 主机时先运行 `npm run build`，再运行 `npm run start`；此脚本启动 Next.js 的 standalone server。公网流量应由 TLS 反向代理转发到 Next.js。若目标是避开目前客户端到 Cloudflare 边缘的故障线路，新 API 的公网 DNS/TLS 入口不能继续经过同一条 Cloudflare 代理路径。`/api/v1` 路由已保留旧服务接口前缀。

## D1 访问

该项目没有 D1 绑定，使用 D1 REST API 和服务端 API Token。它与 Worker 内的 D1 绑定有不同的网络及速率限制特征，且每条数据库语句会产生外部 HTTP 请求。切换生产流量前，应在测试数据库验证完整读写、批量发卡原子性、并发设备绑定和权限过期流程，并确认新主机能稳定访问 Cloudflare API。Cloudflare 将 D1 REST API 定位为偏管理用途并受全局 API 限流，生产负载需先做容量评估。旧数据库中可能仍保留 `points` 列；新后端不再读取或写入该列，避免破坏性迁移。

## Docker 部署

项目提供多阶段 Docker 构建，最终容器只运行 Next.js standalone 服务，并使用非 root 用户。先创建运行时配置：

```sh
cp .env.docker.example .env.docker
```

填写 `.env.docker` 中的 D1 API Token 和运行签名私钥后启动：

```sh
docker compose up -d --build
docker compose ps
curl http://127.0.0.1:3000/health
```

容器监听宿主机的 `3000` 端口。Nginx Proxy Manager 创建 Proxy Host 时，将域名转发到宿主机 `3000` 端口，再由 NPM 申请 HTTPS 证书。`.env.docker` 只用于服务器运行时，不会被 Docker build 复制进镜像，也不应提交到 Git。
