import { initSshTunnel, isSshTunnelReady } from "./lib/ssh-tunnel";
import { execSync } from "child_process";

(async () => {
  console.log("initSshTunnel 시작...");
  await initSshTunnel();
  console.log("ready:", isSshTunnelReady());
  if (isSshTunnelReady()) {
    try {
      const ip = execSync("curl -s --max-time 15 --socks5-hostname 127.0.0.1:11080 https://api.ipify.org", { encoding: "utf8" });
      console.log("exit IP (터널 경유):", ip.trim());
    } catch (e) {
      console.log("IP 조회 실패:", e instanceof Error ? e.message : String(e));
    }
  }
  process.exit(0);
})();
