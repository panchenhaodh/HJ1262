# 运行方式和工具

日常开发直接运行 `node server.mjs` 即可。工程目录使用 UTF-8，Node.js 24 的最新补丁版本内置 SQLite，无需额外数据库或前端构建。若 Windows 限制执行 PowerShell 脚本，可用 `npm.cmd test` 和 `npm.cmd start`。

## 选择运行方式

| 入口 | 适用场景 | 边界 |
| --- | --- | --- |
| `server.mjs` | 本机判定师和六个独立工位 | 监听回环地址，默认连续使用 8080 至 8086，免登录 |
| `compose.yaml` | 本机容器模拟 | 默认仅发布到回环，数据库在项目命名卷 `lab_data` |
| `nas.mjs` + `nas-compose.yml` | 同机 HTTPS 反向代理 | 宿主机回环 18080，由代理提供 TLS，七个独立角色码 |
| `nas.mjs --https` + `remote-compose.yml` | 独立 HTTPS 测试 | 示例绑定回环 64443，容器内端口 18443，独立数据和私有配置 |
| `direct-test.mjs`、`public-trial.mjs` | 特定历史联调流程 | 一个是有访问码的 HTTP 模拟，一个用临时 HTTPS 隧道。都不随常规启动运行 |

项目中的示例域名、地址和人员均用于开发。真实网络参数、数据库、访问码、证书、镜像和完整原始 PDF 均未提供。切勿将免登录模拟端口转发到公网。明文 HTTP 仅适合模拟数据。

## 本地验证

运行 `npm test`。若系统找不到 OpenSSL，只有临时证书握手测试会跳过。可使用 `LAB_TEST_OPENSSL` 指定可执行文件。测试无需连接 NAS。已有数据需要保留时设置独立的 `LAB_DB` 路径，避免和其他实例共用文件。

可选浏览器回归依赖 Playwright 和可用的 Chromium。按本机环境安装它们后运行 `node qa/sequence.cjs` 和 `node qa/browser.cjs`。已有 Chrome 时可指定 `CHROME_PATH`。截图写入 `tmp/`。变更打印时还应实际检查 A4 横竖版和续页。

## 容器示例

以下命令使用独立的 Compose 项目名。只在授权的测试环境执行。预备镜像时需要获取 Node.js 基础镜像。

```sh
docker compose -p hj1262-dev -f compose.yaml config
docker compose -p hj1262-dev -f compose.yaml up -d --build
docker compose -p hj1262-dev -f compose.yaml stop
```

若选择由同机反向代理终止 HTTPS，先把以下占位站点替换为测试用的完整 HTTPS 来源，包含非默认端口，不带路径。代理需保留原始 Host 和 Origin，支持 SSE 流式响应。限制代理可访问的后端和路径。不要将部署操作与本机模拟混用。

```sh
docker compose -p hj1262-proxy -f nas-compose.yml build
docker compose -p hj1262-proxy -f nas-compose.yml run --rm lab node init-nas.mjs https://hj1262.lab.example
docker compose -p hj1262-proxy -f nas-compose.yml up -d
```

仅在私有交互终端使用同项目下的 `docker compose -p hj1262-proxy -f nas-compose.yml exec lab node init-nas.mjs --show`。请勿复制访问码到日志、仓库或 AI 对话。初始化不会覆盖已有配置。网关路径为 `/admin/`、`/seat/1/` 至 `/seat/6/`。

若使用直接 HTTPS，另取独立的项目名。先配置 `LAB_PUBLIC_ORIGIN`，将与域名匹配的证书链和私钥放在本地 `tls/fullchain.pem`、`tls/privkey.pem`，保证容器普通用户可读且其他用户无权读取。对 `remote-compose.yml` 执行 `build`、`run --rm web node init-nas.mjs` 和 `up -d`。示例仅绑定宿主机本机，修改对外发布范围需要另行评审。

## 辅助工具及限制

- `tools/export-records.mjs` 使用与浏览器相同的排版逻辑生成离线 HTML。命令为 `node tools/export-records.mjs 模拟归档.json output/ all`，也可选 `result` 或 `personal`。使用浏览器打印或另存 PDF。
- `public/JL071.svg`、`JL072.svg` 和 `JL074.svg` 已移除机构名称和受控标识，保留表格几何尺寸并标明模拟用途。更换模板时核对版式和字段坐标。`tools/prepare_record_forms.py` 依赖 PyMuPDF，会按原文件名覆盖模板。只在私有副本处理有权使用的单页源文件，切勿把重新带有标识的产物提交到公开仓库。
- `tools/pack_*.py` 是离线制镜工具，依赖已校验的外部镜像清单、配置和层文件 `tmp/node-image/`。隧道测试另需相应可执行文件。不要绕过摘要校验。一般开发用 Dockerfile 即可。
- `tools/lan_station_cards.py` 需要 OpenCV 和 NumPy。`tools/lan-transfer.mjs` 与 `tools/start-upgrade.mjs` 涉及数据迁移。测试使用模拟请求，实际执行前须验证地址、停机安排、备份及回退方案。
- `tools/direct-access.mjs`、`tools/check-direct-test.mjs` 和 `tools/trial-access.mjs` 供独立测试场景使用。公开版使用示例域名，本机检查只连回环地址。原设备的私有配置不兼容此公开示例，请勿直接覆盖运行中的部署。
