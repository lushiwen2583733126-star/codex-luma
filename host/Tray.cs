// Build with the Windows .NET Framework C# compiler. No elevated installation.
using System;
using System.IO;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Threading;
using System.Security.Principal;
using System.Globalization;
using System.Management;

public static class Listener {
    [DllImport("iphlpapi.dll", SetLastError=true)]
    static extern uint GetExtendedTcpTable(IntPtr table,ref int size,bool order,int family,int klass,uint reserved);
    // The Store profile can leave DevToolsActivePort from an earlier launch.
    // Accept only a single loopback listener on a verified desktop process
    // explicitly started with the statistics flags. Do not probe other ports.
    static int cachedOwner,cachedPort;
    static long cachedStart;
    public static int Dynamic(int[] owners){
        if(owners.Length==0)return 0;
        if(cachedOwner!=0&&owners.Contains(cachedOwner)&&Check(cachedPort,new int[]{cachedOwner})){
            using(var p=Process.GetProcessById(cachedOwner)){
                if(p.StartTime.ToFileTimeUtc()==cachedStart)return cachedPort;
            }
        }
        cachedOwner=0;
        int size=0;
        if(GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,3,0)!=122||size<4)return 0;
        IntPtr mem=Marshal.AllocHGlobal(size);
        int pid=0,port=0;
        try{
            if(GetExtendedTcpTable(mem,ref size,false,2,3,0)!=0)return 0;
            int count=Marshal.ReadInt32(mem);
            if(count<0||count>(size-4)/24)return 0;
            for(int i=0;i<count;i++){
                int off=4+i*24;
                int owner=Marshal.ReadInt32(mem,off+20);
                if(!owners.Contains(owner)||Marshal.ReadInt32(mem,off+4)!=0x0100007f)continue;
                if(port!=0)return 0;
                pid=owner;port=Marshal.ReadByte(mem,off+8)*256+Marshal.ReadByte(mem,off+9);
            }
        }finally{Marshal.FreeHGlobal(mem);}
        if(port==0||!Check(port,new int[]{pid}))return 0;
        using(var process=Process.GetProcessById(pid))
        using(var query=new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId="+pid))
        using(var result=query.Get()){
            foreach(ManagementObject item in result)using(item){
                string[] argv=Convert.ToString(item["CommandLine"]).Split(' ');
                if(!argv.Contains("--remote-debugging-port=0")||!argv.Contains("--remote-debugging-address=127.0.0.1")||
                   argv.Any(x=>x.StartsWith("--type=")||x.StartsWith("--user-data-dir=")))return 0;
                cachedStart=process.StartTime.ToFileTimeUtc();cachedOwner=pid;cachedPort=port;
                return port;
            }
        }
        return 0;
    }
    // IPv4 and IPv6 TCP_TABLE_OWNER_PID_LISTENER. Reject wildcard and mixed owners.
    public static bool Check(int port, int[] owners) {
        if(port<1||port>65535||owners.Length==0)return false;
        bool found=false;
        foreach(int af in new int[]{2,23}) {
            int size=0;
            if(GetExtendedTcpTable(IntPtr.Zero,ref size,false,af,3,0)!=122||size<4)return false;
            IntPtr mem=Marshal.AllocHGlobal(size);
            try {
                if(GetExtendedTcpTable(mem,ref size,false,af,3,0)!=0)return false;
                int count=Marshal.ReadInt32(mem),stride=af==2?24:56;
                if(count<0||count>(size-4)/stride)return false;
                for(int i=0;i<count;i++) {
                    int off=4+i*stride, p=off+(af==2?8:20);
                    if(Marshal.ReadByte(mem,p)*256+Marshal.ReadByte(mem,p+1)!=port)continue;
                    if(af!=2||Marshal.ReadInt32(mem,off+4)!=0x0100007f||
                       !owners.Contains(Marshal.ReadInt32(mem,off+20)))return false;
                    found=true;
                }
            } finally {Marshal.FreeHGlobal(mem);}
        }
        return found;
    }
}
public sealed class ComposerTray : ApplicationContext {
    public sealed class WindowData { public int? minutes; public double remaining; public long? resetsAt; }
    public sealed class Quota {public WindowData[] windows; public string reason; public bool blocked; public long? checkedAt; public UsageWindow.History history;}
    public sealed class Status {public string phase; public int worker; public Quota quota; public long updated; public UsageWindow.Snapshot recent;}
    readonly JavaScriptSerializer json=new JavaScriptSerializer();
    static readonly string root=AppDomain.CurrentDomain.BaseDirectory;
    static readonly string state=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"LumaSkin\stats");
    static readonly string disabledFlag=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"LumaSkin\disabled");
    static readonly string tag=@"Local\CodexLuma_2_"+WindowsIdentity.GetCurrent().User.Value;
    static readonly string windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
    static readonly string userData=Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    static readonly string local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string[] candidates=new string[]{
        Path.Combine(local,@"Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Roaming\Codex\web\Codex\DevToolsActivePort"),
        Path.Combine(userData,@"Codex\web\Codex\DevToolsActivePort")
    };
    static readonly int sessionId=Process.GetCurrentProcess().SessionId;
    readonly NotifyIcon tray=new NotifyIcon();
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    readonly ToolStripMenuItem summary=new ToolStripMenuItem("正在检查 Codex…");
    readonly ToolStripMenuItem open=new ToolStripMenuItem("打开 Codex Luma");
    readonly ToolStripMenuItem cancel=new ToolStripMenuItem("取消等待重启");
    readonly ToolStripMenuItem embeddedMode=new ToolStripMenuItem("输入框模式");
    readonly ToolStripMenuItem localMode=new ToolStripMenuItem("独立模式（免调试）");
    readonly UsageWindow dashboard=new UsageWindow();
    static readonly string preference=Path.Combine(state,"standalone.flag");
    bool standalone;
    void ChangeMode(bool localOnly,bool explain){
        if(localOnly)File.WriteAllText(preference,"1");else if(File.Exists(preference))File.Delete(preference);
        standalone=localOnly;armedUntil=DateTime.MinValue;notification=false;missing=0;next=DateTime.MinValue;
        embeddedMode.Checked=!standalone;localMode.Checked=standalone;
        dashboard.Dismissed=false;
        if(!standalone)dashboard.Hide();
        else if(explain&&port!=0)Post("已停止输入框接入。原有调试端口在完全退出 Codex 后关闭。下次以普通方式打开即可。",false);
        Log(standalone?"independent mode":"composer mode");
    }
    readonly EventWaitHandle wantOpen,wantStop;
    string path="",phase="starting",node,detail="",lastError="";
    DateTime next=DateTime.MinValue,resolveAt=DateTime.MinValue,armedUntil=DateTime.MinValue,retryAt=DateTime.MinValue;
    Process worker;
    bool opening,notification,closing,guarding;
    int missing,port;
    static void Log(string s) {
        try{
            string file=Path.Combine(state,"host.log");
            if(File.Exists(file)&&new FileInfo(file).Length>131072)File.WriteAllText(file,"");
            File.AppendAllText(file,DateTime.Now.ToString("o")+" "+s+Environment.NewLine,Encoding.UTF8);
        }catch(IOException e){Trace.WriteLine(e.Message);}
    }
    static ProcessStartInfo StartInfo(string exe,string args) {
        return new ProcessStartInfo(exe,args){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,
            WindowStyle=ProcessWindowStyle.Hidden,RedirectStandardOutput=true,StandardOutputEncoding=Encoding.UTF8};
    }
    static string Package(string action) {
        var psi=StartInfo(Path.Combine(windows,@"System32\WindowsPowerShell\v1.0\powershell.exe"),
            "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \""+Path.Combine(root,@"launcher\package.ps1")+"\" "+action);
        using(var p=Process.Start(psi)) {
            if(!p.WaitForExit(14000))throw new TimeoutException("Store lookup timeout");
            string result=p.StandardOutput.ReadToEnd().Trim();
            if(p.ExitCode!=0||result.Length==0)throw new InvalidOperationException("Store activation or lookup failed");
            return result;
        }
    }
    public static int[] Owners(string exe) {
        var ids=new List<int>();
        foreach(Process p in Process.GetProcessesByName("ChatGPT"))using(p) {
            try{
                if(p.SessionId==sessionId&&String.Equals(p.MainModule.FileName,exe,StringComparison.OrdinalIgnoreCase))ids.Add(p.Id);
            }catch(InvalidOperationException e){Trace.WriteLine(e.Message);}
             catch(System.ComponentModel.Win32Exception e){Trace.WriteLine(e.Message);}
        }
        return ids.ToArray();
    }
    public static int FindPort(int[] owners,string[] files){
        if(owners.Length==0)return 0;
        foreach(string f in files) {
            if(!File.Exists(f))continue;
            try{
                int n;
                using(var rd=new StreamReader(f))
                    if(Int32.TryParse(rd.ReadLine(),out n)&&Listener.Check(n,owners))return n;
            }catch(IOException e){Log("port read "+e.GetType().Name);}
        }
        return Listener.Check(9335,owners)?9335:Listener.Dynamic(owners);
    }
    void EnsureWorker(){
        if(worker!=null&&!worker.HasExited)return;
        if(worker!=null){Log("worker exited "+worker.ExitCode);worker.Dispose();worker=null;retryAt=DateTime.UtcNow.AddSeconds(10);}
        if(DateTime.UtcNow<retryAt)return;
        var psi=StartInfo(node,"\""+Path.Combine(root,@"stats\worker.mjs")+"\"");
        psi.RedirectStandardInput=true;psi.RedirectStandardOutput=false;psi.StandardOutputEncoding=null;
        worker=Process.Start(psi);Log("worker pid "+worker.Id);
    }
    void Post(string text,bool prompt){
        notification=prompt;
        tray.ShowBalloonTip(12000,"Codex Luma",text,ToolTipIcon.Info);
        Log(prompt?"ordinary-start notification requested":"notice "+text);
    }
    static long Millis(){return (DateTime.UtcNow.Ticks-621355968000000000L)/10000;}
    void ShowStatus(){
        string desc=phase=="waiting"?"等待 Codex 启动":phase=="ordinary"?"托盘模式":"正在连接输入框";
        if(phase=="standalone")desc="独立模式";
        Status valid=null;
        var lines=new List<string>();
        string file=Path.Combine(state,"status.json");
        if(worker!=null&&File.Exists(file)&&phase!="waiting"){
            Status s;
            using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
            using(var rd=new StreamReader(stream))s=json.Deserialize<Status>(rd.ReadToEnd());
            if(s.worker==worker.Id&&Millis()-s.updated<35000){
                valid=s;
                if(s.phase=="attached"&&port!=0)desc="已接入壁纸和统计条";
                if(s.quota!=null){
                    var q=s.quota;
                    long now=Millis();
                    if(q.blocked)lines.Add("普通用量受限");
                    if(q.windows!=null&&q.checkedAt.HasValue&&now-q.checkedAt.Value<300000)
                    foreach(var w in q.windows){
                        if(w.resetsAt.HasValue&&w.resetsAt.Value*1000<=now)continue;
                        string name=w.minutes==10080?"每周":w.minutes==300?"5 小时":w.minutes==1440?"每日":w.minutes.HasValue?w.minutes+" 分钟":"账户";
                        string when=w.resetsAt.HasValue?"  ·  "+new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddSeconds(w.resetsAt.Value).ToLocalTime().ToString("MM/dd HH:mm")+" 重置":"";
                        lines.Add((q.reason!=null?"缓存  ":"")+name+"剩余 "+w.remaining.ToString("0.#")+"%"+when);
                    }
                    if(q.reason!=null)lines.Add(q.reason);
                    if(q.history!=null&&q.history.all!=null&&q.history.all.total.HasValue)
                        lines.Add("本机累计 "+q.history.all.total.Value.ToString("N0",CultureInfo.InvariantCulture)+" Token");
                }
            }
        }
        if(standalone&&phase!="waiting"){
            dashboard.SetData(valid);
            if(!dashboard.Visible&&!dashboard.Dismissed)dashboard.Show();
        }else if(dashboard.Visible)dashboard.Hide();
        if(lines.Count==0&&phase!="waiting")lines.Add("等待更新额度");
        if(armedUntil>DateTime.UtcNow)desc="等待正常退出后重开";
        detail=String.Join(Environment.NewLine,lines.ToArray());
        summary.Text=lines.Count==0?desc:detail;
        var title="Codex · "+desc+(lines.Count>0?"\n"+lines[0]:"");
        tray.Text=title.Substring(0,Math.Min(title.Length,63));
        cancel.Visible=armedUntil>DateTime.UtcNow;
        open.Text=standalone?"打开 Codex 和独立窗口":phase=="ordinary"?"以 Luma 模式重启…":"打开 Codex Luma";
    }
    static void EnableSkin(){try{if(File.Exists(disabledFlag))File.Delete(disabledFlag);}catch(IOException e){Log("skin flag "+e.Message);}}
    static void Shell(string file){
        Process.Start(new ProcessStartInfo(Path.Combine(root,file)){WorkingDirectory=root,UseShellExecute=true});
    }
    void Restore(){
        using(var p=Process.Start(StartInfo(node,"\""+Path.Combine(root,"run.mjs")+"\""))){
            bool ok=p.WaitForExit(30000)&&p.ExitCode==0;
            Post(ok?"已恢复原生界面。点「打开 Codex Luma」可重新启用壁纸。":"部分窗口未能恢复，请刷新 Codex 窗口。",false);
        }
    }
    void Activate(bool start){
        Log("activation "+(start?"statistics":"existing")+" pid "+Package(start?"open":"show"));
        next=DateTime.UtcNow.AddSeconds(2);
    }
    bool SafeToRestart(){
        using(var probe=Process.Start(StartInfo(node,"\""+Path.Combine(root,@"stats\quota\session.mjs")+"\" --guard"))){
            bool ready=probe.WaitForExit(6000)&&probe.ExitCode==0;
            Log("restart guard "+(ready?"idle":"busy or unknown"));
            if(!ready)Post("有回合正在进行或无法确认空闲。已取消重启，等完成后再试。",false);
            return ready;
        }
    }
    void RequestRestart(){
        if(guarding)return;
        guarding=true;
        try{
            if(!SafeToRestart())return;
            if(MessageBox.Show("使用 Luma 模式（壁纸和输入框统计）需要正常退出 Codex。会先检查本地回合，确认空闲后才请求关闭窗口。\n\n如果 Codex 缩到托盘，请在其托盘菜单中选择退出。完全退出后 15 分钟内会自动重新打开。请先保存草稿。\n\nLuma 模式会开启仅限本机访问的调试端口。继续吗？",
                "Codex · 以 Luma 模式重启",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            path=Package("path");var ids=Owners(path);
            if(ids.Length==0){Activate(true);return;}
            if(FindPort(ids,candidates)!=0){Activate(false);return;}
            if(!SafeToRestart())return;
            armedUntil=DateTime.UtcNow.AddMinutes(15);
            foreach(int id in ids){
                using(var app=Process.GetProcessById(id)){
                    if(app.MainWindowHandle==IntPtr.Zero||!String.Equals(app.MainModule.FileName,path,StringComparison.OrdinalIgnoreCase))continue;
                    Log("normal window close requested "+id+" result "+app.CloseMainWindow());
                    break;
                }
            }
            Post("已等待正常退出。如 Codex 仍在托盘，请选择退出。可在 Luma 托盘菜单取消等待。",false);
            next=DateTime.MinValue;
        }finally{guarding=false;}
    }
    void Tick(){
        if(closing)return;
        if(wantStop.WaitOne(0)){ExitThread();return;}
        if(wantOpen.WaitOne(0)){opening=true;dashboard.Dismissed=false;next=DateTime.MinValue;}
        if(File.Exists(preference)!=standalone)ChangeMode(!standalone,true);
        if(DateTime.UtcNow<next)return;
        next=DateTime.UtcNow.AddSeconds(5);
        EnsureWorker();
        if(DateTime.UtcNow>=resolveAt||!File.Exists(path)){
            path=Package("path");resolveAt=DateTime.UtcNow.AddMinutes(2);
        }
        var owners=Owners(path);
        if(owners.Length==0&&phase!="waiting"&&phase!="starting"){
            path=Package("path");owners=Owners(path);
        }
        bool active=owners.Length!=0;
        port=standalone?0:FindPort(owners,candidates);
        string current=active?(standalone?"standalone":port==0?"ordinary":"debug"):"waiting";
        if(current!=phase){Log("phase "+current+" port "+port);phase=current;missing=0;notification=false;}
        ShowStatus();
        if(worker!=null)worker.StandardInput.WriteLine(json.Serialize(new {active=active,port=port,standalone=standalone}));
        if(guarding)return;
        if(!active)next=DateTime.UtcNow.AddSeconds(armedUntil>DateTime.UtcNow?2:12);
        if(port!=0)armedUntil=DateTime.MinValue;
        if(opening||(!active&&armedUntil>DateTime.UtcNow)){
            opening=false;armedUntil=DateTime.MinValue;
            if(standalone){dashboard.Dismissed=false;Activate(false);}
            else if(active&&port==0){Activate(false);RequestRestart();}
            else Activate(!active);
        }else if(phase=="ordinary"&&++missing==2&&armedUntil<DateTime.UtcNow){
            Post("普通启动也能在这里查看额度。点此可选择以 Luma 模式重启，启用壁纸和输入框统计。",true);
        }
        lastError="";
    }
    void Execute(Action f){
        try{f();}catch(Exception e){
            string msg=e.GetType().Name+" "+e.Message;
            if(msg!=lastError){lastError=msg;Log(msg);summary.Text="检查失败，请查看 host.log";tray.Text="Codex Luma · 检查失败";}
            next=DateTime.UtcNow.AddSeconds(10);
        }
    }
    public ComposerTray(EventWaitHandle op, EventWaitHandle stop,bool launch){
        wantOpen=op;wantStop=stop;opening=launch;
        node=File.ReadAllText(Path.Combine(root,"node.path")).Trim();
        var menu=new ContextMenuStrip();
        summary.Enabled=false;menu.Items.Add(summary);menu.Items.Add(new ToolStripSeparator());
        standalone=File.Exists(preference);
        embeddedMode.Checked=!standalone;localMode.Checked=standalone;
        menu.Items.Add(embeddedMode);menu.Items.Add(localMode);
        embeddedMode.Click+=(s,e)=>Execute(()=>ChangeMode(false,true));
        localMode.Click+=(s,e)=>Execute(()=>ChangeMode(true,true));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(open);open.Click+=(s,e)=>{EnableSkin();dashboard.Dismissed=false;opening=true;next=DateTime.MinValue;};
        menu.Items.Add(cancel);cancel.Visible=false;cancel.Click+=(s,e)=>{armedUntil=DateTime.MinValue;next=DateTime.MinValue;};
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("切换壁纸…",null,(s,e)=>Execute(()=>Shell("Start.cmd")));
        menu.Items.Add("恢复原生界面",null,(s,e)=>Execute(()=>Restore()));
        menu.Items.Add("打开状态目录",null,(s,e)=>Process.Start("explorer.exe","\""+state+"\""));
        menu.Items.Add("退出 Codex Luma 监视器",null,(s,e)=>ExitThread());
        tray.ContextMenuStrip=menu;tray.Text="Codex Luma";
        tray.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Visible=true;
        tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)menu.Show(Cursor.Position);};
        tray.BalloonTipClicked+=(s,e)=>{if(notification&&phase=="ordinary")Execute(RequestRestart);};
        timer.Interval=800;timer.Tick+=(s,e)=>Execute(Tick);timer.Start();
        Log("monitor started "+Process.GetCurrentProcess().Id);
    }
    protected override void ExitThreadCore(){
        closing=true;timer.Stop();tray.Visible=false;tray.Dispose();dashboard.Shutdown();
        if(worker!=null&&!worker.HasExited){
            try{worker.StandardInput.Close();worker.WaitForExit(9000);}catch(IOException e){Log(e.Message);}
        }
        Log("monitor stopped");base.ExitThreadCore();
    }
    [STAThread]
    static int Main(string[] args){
        bool launch=args.Contains("--open"),stop=args.Contains("--stop");
        // "Codex Luma" always brings the wallpaper back, also when another instance is running.
        if(launch)EnableSkin();
        using(var m=new Mutex(false,tag))
        using(var op=new EventWaitHandle(false,EventResetMode.AutoReset,tag+"_open"))
        using(var quit=new EventWaitHandle(false,EventResetMode.AutoReset,tag+"_quit")){
            bool got;
            try{got=m.WaitOne(0);}catch(AbandonedMutexException){got=true;}
            if(!got){
                if(launch)op.Set();
                if(stop){quit.Set();try{if(!m.WaitOne(15000))return 4;}catch(AbandonedMutexException){got=true;}m.ReleaseMutex();}
                return 0;
            }
            try{
                if(stop)return 0;
                Directory.CreateDirectory(state);
                Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new ComposerTray(op,quit,launch));return 0;
            }catch(Exception e){Log(e.ToString());return 1;}
            finally{m.ReleaseMutex();}
        }
    }
}
