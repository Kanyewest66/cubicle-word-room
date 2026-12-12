# 不想到一起就无法走出的房间

> **321打开隔间门，想到一起才能走出房间**

一款免注册、移动端优先的双人闭门联想撞词游戏。零第三方依赖，纯 Node.js 前后端一体架构，支持 **双设备在线隔间（SSE 实时推送 + HTTP 轮询自动兜底）** 与 **同设备轮流防偷看** 两种玩法。

---

## 一、云端 24 小时免费部署（ClawCloud Run，推荐）

本仓库已内置 `Dockerfile` 与 `.github/workflows/docker-publish.yml`：每次推送到 `main` 分支后，GitHub Actions 会自动跑完单元测试并把镜像发布到 GitHub Container Registry（GHCR）。

### 1. 确保 GHCR 镜像为公开（首次推送后操作一次即可）
1. 打开你的 GitHub 仓库主页，等待 **Actions** 里的 `Build and Publish Docker Image` 变成绿色对勾（约 1 分钟）。
2. 在仓库右侧栏点击 **Packages** → 进入镜像页面 → 点击右侧 **Package settings** → 拉到最底部 **Danger Zone** → 点击 **Change visibility** 改为 **Public**。
3. 复制镜像地址，格式为：
   ```text
   ghcr.io/<你的GitHub用户名小写>/<仓库名小写>:latest
   ```

### 2. 在 ClawCloud Run 一键启动
1. 使用注册满 180 天的 GitHub 账号登录 [ClawCloud Run](https://run.claw.cloud/)（选择 **Singapore 新加坡** 或 **Japan 日本** 区域，国内手机直连更稳）。
2. 进入 **App Launchpad** → 点击 **Create Application**，按以下参数填写：
   - **Application Name**：`cubicle-room`（可自定义）
   - **Image Name**：粘贴上面复制的 `ghcr.io/<用户名>/<仓库名>:latest`
   - **Usage / 资源配置**：CPU `0.2 Core`、Memory `256 MB`（单容器月耗远低于每月 \$5 免费额度，可 24 小时不休眠）
   - **Network / 网络**：
     - Container Port：`3000`
     - 打开 **Public Access（开启公网访问）**，协议选 `HTTP`
3. 点击右上角 **Deploy Application**，等待约 20 秒状态变为 `Running` 后，点击生成的 `https://...` 公网链接即可直接发到微信和异地朋友开玩！

> **后续更新代码怎么同步上线？**
> 只需要 `git push` 推到 GitHub，等 1 分钟 Actions 构建完成，再到 ClawCloud Run 应用页面点一下 **Restart（重启）** 就会自动拉取最新镜像。

---

## 二、本机快速启动（电脑 / 同 Wi-Fi 双手机）

1. 确保电脑已安装 Node.js 20+。
2. 双击目录里的 **`启动游戏.bat`**，或在终端运行：
   ```bash
   node server/index.js
   ```
3. 启动后终端会打印本机与局域网手机访问地址（默认端口 `3000`）。

---

## 三、临时 0 付费内网穿透（不想折腾云端时）

本地运行 `node server/index.js` 后，另开终端执行免费内网穿透（如 `cpolar http 3000` 或 SakuraFrp 映射到 `127.0.0.1:3000`），把生成的公网地址发给朋友即可。

---

## 四、运行自动化测试

```bash
node --test tests/engine.test.js
```
