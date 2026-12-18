# wow-card-next

独立的 Next.js Node.js 后端，保留旧服务的 `/api/v1` 路径和 JSON 响应契约。它不会作为 Cloudflare Worker 运行；数据库请求由服务端使用 Cloudflare D1 HTTPS API 发出。

当前保留的接口包括健康检查、卡密生成/试用/登录验证/运行令牌/退出/解绑、卡密管理、创建者卡密列表和管理员登录。积分接口、积分扣减和积分字段读写已移除；只有管理员可以生成卡密，生成记录仍保留 `created_by`。

## 管理页面

管理页面与 API 一同运行，打开服务域名根路径即可进入登录检查页面，无需单独部署前端或配置 API 域名：

| 地址 | 功能 |
| --- | --- |
| `/login.html` | 卡密登录 |
| `/manage.html` | 卡密列表、搜索、排序；管理员可编辑、解绑和删除 |
| `/generate.html` | 管理员配置权限并批量生成卡密 |
| `/settings.html` | 管理员设置本浏览器的编辑、解绑、删除按钮显示 |

生成卡密时，前端在请求中固定发送 `generate_key: "wow2026"`，页面不显示该字段；后端独立校验该字段严格等于 `wow2026` 后才允许写入数据库。

只有创建者卡密为 `ZXCC123455` 的管理员可以创建“测试”类型卡密。后端校验实际登录账号，限制生成测试权限、创建试用卡以及给卡密编辑测试权限的操作。

普通用户登录后进入自己的创建记录列表，不能进入发卡与设置页面；服务端继续校验管理员权限。页面请求当前域名下的 `/api/v1`，Bootstrap 样式、脚本和图标字体均由当前服务提供。原积分页面和积分导航不包含在新项目中。切换域名后需重新登录。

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

GitHub Actions 负责测试、构建 Linux amd64 镜像并发布到 GHCR；VPS 只拉取镜像运行，无需安装 Node.js 或在 VPS 执行 `npm ci`、`npm run build`。

### GitHub 构建与发布

推送到 `main` 或在 Actions 页面手动运行 **Publish Docker image** 后，工作流会执行：

1. 在 Docker 构建阶段执行项目测试和 Next.js standalone 构建。
2. 启动非 root 容器，验证 `/health` 返回 200、无效授权请求返回 400。
3. 验证成功后发布两个标签：

```text
ghcr.io/wangl886/wow-card:latest
ghcr.io/wangl886/wow-card:sha-完整提交SHA
```

工作流使用 GitHub 自动提供的 `GITHUB_TOKEN`，权限为 `contents: read`、`packages: write`。不需要把 Cloudflare API Token 或签名私钥配置到 GitHub Actions；这些凭据只在 VPS 运行时提供。Docker 构建上下文排除了所有 `.env*` 文件。

### VPS 首次启动

第一次镜像发布成功后，在 VPS 项目目录执行。已有仓库时只需 `git pull`：

```sh
git clone https://github.com/wangl886/wow-card.git /root/docker/wow-card
cd /root/docker/wow-card
cp .env.docker.example .env.docker
chmod 600 .env.docker
```

填写 `.env.docker` 中的 D1 配置和原有运行签名私钥。GHCR 镜像如果是私有的，先登录（使用具备该包读取权限、包含 `read:packages` 的 GitHub classic PAT，按提示输入 Token）：

```sh
docker login ghcr.io -u 你的GitHub用户名
```

公开镜像无需登录。是否公开由仓库所有者在 GitHub Packages 中决定，本项目的工作流不会改变包可见性。

```sh
docker compose pull
docker compose up -d --no-build
docker compose ps
curl --fail http://127.0.0.1:3000/health
```

不要再在 VPS 使用 `docker compose up --build`。`/health` 确认应用服务运行；D1 连接和签名配置仍需通过实际业务验收。

### Nginx Proxy Manager

默认配置将宿主机 `3000` 端口映射到应用容器。NPM 如果运行在另一个 Docker 容器中，可将 Forward Hostname/IP 配置为它能访问的宿主机地址，Forward Port 为 `3000`、Scheme 为 `http`；不能用 NPM 容器自己的 `127.0.0.1` 指向应用。

也可以使用同一个 Docker 网络，通过服务名反代。先查看 NPM 容器的网络名：

```sh
docker inspect --format '{{json .NetworkSettings.Networks}}' 你的NPM容器名
```

将下面的网络名替换为实际值，后续每次操作都使用相同的 Compose 文件组合：

```sh
export NPM_NETWORK=实际NPM网络名
docker compose -f compose.yaml -f compose.npm.yaml pull
docker compose -f compose.yaml -f compose.npm.yaml up -d --no-build
```

NPM 中创建后端 API 的 Proxy Host，Forward Hostname/IP 为 `wow-card-next`，Forward Port 为 `3000`，Scheme 为 `http`，再配置 HTTPS 证书。

### 更新和回滚

更新镜像只需：

```sh
docker compose pull
docker compose up -d --no-build
docker compose ps
```

如果使用 NPM 共享网络，以上命令也需要带上 `-f compose.yaml -f compose.npm.yaml`。

回滚到某次已发布的提交时，用其完整 SHA 标签：

```sh
export WOW_CARD_IMAGE_TAG=sha-要回滚的完整提交SHA
docker compose pull
docker compose up -d --no-build
```

恢复跟随 `latest` 时先执行 `unset WOW_CARD_IMAGE_TAG`，再拉取和启动。`.env.docker` 不在镜像中，更新镜像保留 VPS 上的运行配置。
