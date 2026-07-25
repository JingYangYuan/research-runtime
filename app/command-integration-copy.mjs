export function commandIntegrationCopy(platform) {
  const mac = platform === "darwin";
  return {
    checking: mac ? "正在检查当前用户 shell 启动文件…" : "正在检查当前用户 PATH…",
    readError: mac ? "无法读取当前用户 shell 启动文件" : "无法读取当前用户 PATH",
    synced: mac ? "已同步到当前用户 shell 启动文件" : "已同步到当前用户 PATH",
    needsSync: mac ? "尚未同步到当前用户 shell 启动文件" : "尚未同步到当前用户 PATH",
    sync: mac ? "同步到当前用户 shell 启动文件" : "同步到当前用户 PATH",
    resync: mac ? "重新同步当前用户 shell 启动文件" : "重新同步当前用户 PATH",
    dialogTitle: mac ? "同步新命令到 shell 启动文件？" : "同步新命令到 PATH？",
    dialogConfirm: mac ? "同步 shell 启动文件" : "同步 PATH",
    dialogPreserve: mac
      ? "仅修改当前 macOS 用户的 zsh/bash 启动文件；不会修改系统 PATH 或许可证文件。"
      : "仅修改当前 Windows 用户的 PATH；不会修改系统 PATH 或许可证文件。"
  };
}
