import os from 'node:os';
import { createAppServer } from './httpApp.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const server = createAppServer();

server.listen(PORT, HOST, () => {
  const lanIps = getLanIps();
  console.log('');
  console.log('====================================================');
  console.log('  不想到一起就无法走出的房间 · 服务已启动');
  console.log('====================================================');
  console.log(`  本机访问:   http://localhost:${PORT}`);
  for (const ip of lanIps) {
    console.log(`  局域网手机: http://${ip}:${PORT}`);
  }
  console.log('----------------------------------------------------');
  console.log('  异地好友免费联机: 另开终端运行 cpolar http ' + PORT);
  console.log('  详见 README.md 中的 0 付费国内联机指南');
  console.log('====================================================');
  console.log('');
});

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const item of list) {
      if (item.family === 'IPv4' && !item.internal) {
        ips.push(item.address);
      }
    }
  }
  return ips;
}

function shutdown() {
  server.roomStore.destroy();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
