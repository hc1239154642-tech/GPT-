using System;
using System.Diagnostics;
using System.IO;

internal static class Launcher
{
    private static int Main()
    {
        string directory = AppDomain.CurrentDomain.BaseDirectory;
        string batchPath = Path.Combine(directory, "启动助手.bat");
        if (!File.Exists(batchPath))
        {
            Console.Error.WriteLine("找不到启动助手.bat，请重新安装 GPT 客户端助手。");
            return 2;
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = batchPath,
                WorkingDirectory = directory,
                UseShellExecute = true
            });
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("无法启动 GPT 客户端助手：" + error.Message);
            return 1;
        }
    }
}
