using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Markup;
using System.Windows.Threading;
using Forms=System.Windows.Forms;

[assembly:AssemblyVersion("0.7.4.0")]
[assembly:AssemblyProduct("LAN Agent")]
[assembly:AssemblyTitle("LAN Agent · 远程项目")]

namespace Lan {
 internal partial class Shell {
  static bool pendingUpdate;
  readonly Window win;
  Bridge api;
  readonly DispatcherTimer poll=new DispatcherTimer{Interval=TimeSpan.FromSeconds(4)};
  bool invite,pairQuestion,zipQuestion;
  readonly string[] pages={"Guide","Host","Pair","Chat","Plugin"};
  string page="Host", approval="";
  bool receiving,paired,legacy,installed,active,closing,ready;
  int busy;
  T Get<T>(string id) where T:class {return (T)win.FindName(id);}
  TextBlock Label(string id){return Get<TextBlock>(id);}
  TextBox Field(string id){return Get<TextBox>(id);}
  Button Btn(string id){return Get<Button>(id);}
  void Show(string id,bool yes){Get<UIElement>(id).Visibility=yes?Visibility.Visible:Visibility.Collapsed;}
  void Enable(string id,bool yes){Get<UIElement>(id).IsEnabled=yes;}
  bool Shown(string id){return Get<UIElement>(id).Visibility==Visibility.Visible;}
  bool IsChecked(string id){return Get<System.Windows.Controls.Primitives.ToggleButton>(id).IsChecked==true;}
  static Brush ColorOf(string hex){return (Brush)new BrushConverter().ConvertFromString(hex);}
  void Note(string text,bool error=false){
    Label("Note").Text=text;
    Label("Note").ToolTip=text;
    Show("Note",!String.IsNullOrEmpty(text));
    Label("Note").Foreground=ColorOf(error?"#AF343A":"#426376");
  }
  bool Confirm(string msg){
    return MessageBox.Show(win,msg,"LAN Agent",MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)==MessageBoxResult.Yes;
  }
  void Action(string name,Func<Task> action){
    Btn(name).Click+=async(s,e)=>await Run(action,name);
  }
  async Task Run(Func<Task> action,string name=null){
    if(name!=null)Enable(name,false);
    if(++busy==1)Show("Busy",true);
    try{await action();}
    catch(Exception e){Note(e.Message,true);}
    finally{
      if(--busy==0)Show("Busy",false);
      if(name!=null)Enable(name,true);
      if(name=="Send"||name=="Attach")UpdateComposer();
    }
  }
  public Shell(){
    using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("Main.xaml"))
      win=(Window)XamlReader.Load(stream);
    var work=SystemParameters.WorkArea;
    win.MinHeight=Math.Min(win.MinHeight,work.Height);
    win.MinWidth=Math.Min(win.MinWidth,work.Width);
    win.Height=Math.Min(win.Height,work.Height);
    win.Width=Math.Min(win.Width,work.Width);
    Label("Machine").Text=Environment.MachineName;
    foreach(string p in pages)Get<RadioButton>("Nav"+p).Checked+=(s,e)=>Navigate(p);
    Btn("Browse").Click+=(s,e)=>{
      using(var d=new Forms.FolderBrowserDialog{Description="选择本机用于远程任务的项目目录",ShowNewFolderButton=true}){
        if(Directory.Exists(Field("Folder").Text))d.SelectedPath=Field("Folder").Text;
        if(d.ShowDialog()==Forms.DialogResult.OK)Field("Folder").Text=d.SelectedPath;
      }
    };
    Action("RefreshIP",async()=>{Apply(await api.Call("state"),true);Note("地址列表已刷新。");});
    Action("Start",async()=>{
      if(settingLink||reconnecting)return;
      if(receiving){
        if(active&&!Confirm("正在处理任务。停止接收会中止当前任务，继续吗？"))return;
        await Stop();
      }else if(direct){paused=false;await RestoreAfterPause();}
      else await Start(legacy);
    });
    Action("Rotate",async()=>{
      if(settingLink||reconnecting)return;
      if(active){Note("请先结束本轮任务再更换配对。",true);return;}
      if(!Confirm("所有操控端的旧连接都将失效，需要分别重新配对。旧会话留在本机。只添加电脑请取消并点“添加操控端”。确定全部重新配对？"))return;
      await Stop();await Start(true);
    });
    Action("Copy",async()=>{
      if(!receiving){
        if(direct){paused=false;await RestoreAfterPause();}
        else await Start(false);
        if(invite)return;
      }
      if(receiving)await Invite();
    });
    Action("Paste",async()=>{
      var list=Get<ComboBox>("Devices");list.Items.Clear();
      Note("正在接收附近电脑发出的邀请…");
      var devices=await api.Call("discover");
      foreach(dynamic entry in devices)list.Items.Add(new ComboBoxItem{Content=entry.name+"  ·  "+entry.ip,Tag=entry.id});
      if(list.Items.Count>0)list.SelectedIndex=0;
      Note(list.Items.Count==0?"首次配对请在被控端点“允许配对”或“添加操控端”。已有配对时点“一键续连”。":"选择对方，再点请求连接。");
    });
    Action("Pair",async()=>{
      var entry=Get<ComboBox>("Devices").SelectedItem as ComboBoxItem;
      if(entry==null)throw new Exception(paired?"继续使用原配对请点“一键续连”。更换被控端时请先查找电脑。":"请先查找附近的被控端。");
      if(paired&&!Confirm("要继续原会话，请选“否”再点“一键续连”。地址变更时可用“修复地址”。\n\n与「"+entry.Content+"」配对会替换当前连接。双方已验证设备身份、且项目相同时，可在授权后继续原会话。其他记录只在本机保留。\n\n确定新建配对吗？"))return;
      var info=await api.Call("connect",new{id=entry.Tag});
      pairing=true;Show("PeerActions",false);Show("PeerOptions",false);Show("RepairPane",false);UpdateComposer();
      Label("Match").Text="核对  "+info.match+"  ·  请在被控端确认";
      Label("Match").FontSize=16;Note("只在两边校验字样相同时允许配对。");
    });
    Action("DeepSeek",async()=>{
      var result=await api.Call("deepseek");
      OpenFolder((string)result.directory);
      Note("已准备好本地插件。请在 DeepSeek Harness 中选择此目录。");
    });
    Action("Forget",async()=>{
      if(!Confirm("永久删除本机保存的配对？删除后无法一键续连，需要重新核对配对。历史记录会保留。\n\n只是暂时不用，请点“否”再选“暂时断开”。要撤销访问权限，请在被控端移除本机。"))return;
      Apply(await api.Call("forget"));Label("Match").Text="配对已解除，请重新查找被控端。";chatKind="inbox";ClearChat();autoSync=false;
      Note("已解除本机配对。");
    });
    SetupConnection();
    Btn("GoChat").Click+=(s,e)=>OpenController();
    Btn("Example").Click+=(s,e)=>{Clipboard.SetText(Label("ExampleText").Text);Note("已复制示例，可以粘贴到 Codex 新聊天。");};
    Action("Allow",()=>Decide("once"));Action("Deny",()=>Decide("deny"));Action("Trust",()=>Decide("session"));
    Action("CancelLocal",async()=>{await api.Call("cancelLocal");Note("已请求中止当前任务。");});
    Action("Revoke",async()=>{Apply(await api.Call("clearTemporary"));Note("已取消临时信任，已授权的直连不受影响。");});
    SetupDirect();
    SetupChat();
    SetupUpdate();
    poll.Tick+=async(s,e)=>await RefreshDevices();
    win.Loaded+=async(s,e)=>{
      try{
        api=new Bridge(win.Dispatcher);api.Notice+=OnNotice;
        var initial=await api.Call("state");Apply(initial,true);
        if(!paired){chatKind="inbox";ClearChat();}
        ready=true;
        if(paired&&!legacy)Get<RadioButton>("NavChat").IsChecked=true;
        else if(!legacy&&!(bool)initial.hasController&&String.IsNullOrEmpty((string)initial.root))Get<RadioButton>("NavGuide").IsChecked=true;
        Note(page=="Chat"&&!legacy?"":legacy?"请关闭旧版接收窗口。建议用新版重新配对，原有会话留在本机。":direct?"正在恢复已授权的直连…":"按“快速开始”选择本机角色，直接用窗口聊天无需安装插件。");

        string restart=Environment.GetEnvironmentVariable("LAN_AGENT_RESTART_ID");
        if(restart=="rollback")Note("更新未完成，已恢复原版本。",true);
        else if(pendingUpdate){
          await api.Call("updateReady");
          pendingUpdate=false;
          Note("已更新至 "+Release.Current+"，正在同步本机插件…");
          await Run(async()=>{string result=await api.Call("updatePlugins");Apply(await api.Call("state"));Note("已更新至 "+Release.Current+"。"+result);});
        }
        if(!closing){
          await RestoreDirect(true);
          if(!closing)poll.Start();
        }
      }catch(Exception ex){
        // An unacknowledged child must release the exe for the parent's rollback.
        if(!pendingUpdate)MessageBox.Show(win,ex.Message,"LAN Agent");
        closing=true;win.Close();
      }
    };
    win.Closing+=async(s,e)=>{
      if(closing)return;
      if(updating){e.Cancel=true;Note("正在验证或安装版本，请稍候。");return;}
      if((receiving||downloading||busy>0)&&!Confirm("退出会停止本机接收和当前操作。若要保留接收，请最小化窗口。确定退出？")){e.Cancel=true;return;}
      closing=true;poll.Stop();
      if(receiving&&api!=null){
        e.Cancel=true;
        win.IsEnabled=false;
        try{await Task.WhenAny(api.Call("stop"),Task.Delay(5500));}catch{}
        await win.Dispatcher.InvokeAsync(new Action(()=>win.Close()));
      }
    };
    win.Closed+=(s,e)=>{if(api!=null)api.Dispose();};
  }
  async Task Invite(){
    if(invite){await api.Call("endInvite");return;}
    await api.Call("addController");Show("Masked",true);
    invite=true;Btn("Copy").Content="停止邀请";
    Label("Masked").Text="等待附近电脑 · 2 分钟";
    Note("请在另一台电脑查找本机。确认前核对两边的校验字样。");
  }
  async void Navigate(string target){
    page=target;
    bool chat=page=="Chat";
    Show("StandardRail",!chat);
    Get<DockPanel>("Body").Margin=chat?new Thickness(0):new Thickness(22,18,22,10);
    Get<DockPanel>("Body").Background=chat?Brushes.White:Brushes.Transparent;
    Get<StackPanel>("StatusBar").Margin=chat?new Thickness(24,0,24,2):new Thickness(0);
    Label("Note").MaxHeight=chat?44:66;
    if(!ready)Note("");
    foreach(string p in pages)Show(p+"Page",p==page);
    if(!ready)return;
    Note("");
    if(page=="Chat"){
      if(paired&&Outgoing&&current==""&&chosen.Count==0&&Field("Draft").Text=="")ClearChat();
      await Run(()=>Refresh(paired));
      if(Shown("Composer"))Field("Draft").Focus();
    }
    if(page=="Pair"&&paired&&!pairing&&!resumingPeer)await Run(Check);
    if(page=="Plugin"&&!diagnosing)await Run(()=>Inspect(false));
  }
  void Apply(dynamic state,bool update=false){
    if(peerId!=(string)state.peerId){DropDrafts();ClearPictures();}
    paired=(string)state.peer!="";
    receiving=(bool)state.receiving;
    legacy=(bool)state.legacy;
    var ip=Get<ComboBox>("IP");
    if(update||ip.Items.Count==0){
      ip.Items.Clear();
      foreach(object entry in state.ips)ip.Items.Add(entry);
      if(ip.Items.Count>0)ip.SelectedIndex=ip.Items.Contains(state.ip)?ip.Items.IndexOf(state.ip):0;
      if(Field("Folder").Text.Length==0)Field("Folder").Text=state.root;
    }
    ApplyConnection(state);
    if(!paired)Label("Peer").Text="尚未配对";
    if(paired)Label("Direct").ToolTip="直连  ·  "+state.peer+"\n远程任务使用 GPT-6.3 Astra · 极高";
    UpdateComposer();
  }
  async Task Start(bool rotate,bool allowDirect=false,string device=null){
    var ip=(string)Get<ComboBox>("IP").SelectedItem;
    if(String.IsNullOrEmpty(ip))throw new Exception("没有可用的局域网地址，请联网后点刷新。");
    var folder=Field("Folder").Text.Trim().Trim('"');
    if(folder=="")throw new Exception("请先选择项目文件夹。");
    if(rotate&&legacy&&!Confirm("启用新版配对后，旧连接失效，原有记录仍可离线查看。继续吗？"))return;
    settingLink=true;Enable("Setup",false);Enable("Copy",false);Note("正在检查 Codex 登录和接收地址…");
    try{
      var state=await api.Call("start",new{folder,ip,write=IsChecked("Writable"),rotate,direct=allowDirect,device,trust=IsChecked("TrustSaved"),share=Field("Share").Text.Trim()});
      Apply(state);Get<CheckBox>("TrustSaved").IsChecked=false;
      if(!direct)Label("Activity").Text=(bool)state.trusted?"已信任配对电脑，停止接收后恢复确认。":"准备就绪，等待另一台电脑发送任务。";
      Note("已开始接收，已配对的设备可直接发送任务。");if(!(bool)state.hasController)await Invite();
    }finally{settingLink=false;Enable("Setup",!receiving&&!direct);Enable("Copy",true);}
  }
  async Task Stop(){
    invite=false;paused=direct;
    Apply(await api.Call("stop"));Show("Revoke",false);
    SetActive(false);Label("Activity").Text="已停止接收。";Note(direct?"本次暂停接收，下次打开窗口恢复直连。":"已关闭本机接收。");
  }
  void SetActive(bool on){active=on;Show("CancelLocal",on&&approval=="");}
  async Task Decide(string choice){
    var token=approval;bool pairing=pairQuestion,zip=zipQuestion;
    await api.Call("decide",new{token,choice});
    if(zip)return;
    if(pairing){
      var state=await api.Call("state");Apply(state);
      Label("Activity").Text=choice=="deny"?"已拒绝配对。":!(bool)state.hasController?"配对未完成，请重试。":choice=="direct"?"已为该电脑开启直连，下次打开窗口自动恢复。":choice=="session"?"本次接收期间免确认。":"已允许配对，等待任务。";
      return;
    }
    if(choice=="session")Show("Revoke",true);
    Label("Activity").Text=choice=="deny"?"已拒绝本次请求。":"Codex 正在处理任务…";
  }
  async void OnNotice(string name,dynamic data){
    if(closing)return;
    if(name=="zipActivity"){
      Label("Activity").Text=data.text;SetActive(!(bool)data.done);return;
    }
    if(name=="zipProgress"){
      string phase=data.phase;double total=Convert.ToDouble(data.size),n=Convert.ToDouble(data.bytes);
      var bar=Get<ProgressBar>("Bar");bar.IsIndeterminate=total<=0;if(total>0)bar.Value=100*n/total;
      Label("FileProgress").Text=phase=="waiting"?"等待被控端确认项目下载…":(phase=="packing"?"正在打包  ":"正在下载  ")+SizeOf(n)+" / "+SizeOf(total);
      return;
    }
    if(name=="upload"){
      Show("UploadPanel",true);
      bool waiting=data.waiting;
      var b=Get<ProgressBar>("UploadBar");b.IsIndeterminate=waiting;
      if(!waiting)b.Value=100.0*Convert.ToDouble(data.bytes)/Convert.ToDouble(data.size);
      Label("UploadInfo").Text=waiting?"正在等待被控端批准原件…":"发送原件  "+SizeOf(Convert.ToDouble(data.bytes))+" / "+SizeOf(Convert.ToDouble(data.size));return;
    }
    if(name=="inviteEnd"){
      invite=false;Show("Masked",false);Btn("Copy").Content=Get<StackPanel>("Controllers").Children.Count>0?"＋ 添加操控端":"允许配对";return;
    }
    if(name=="paired"||name=="pairFailed"){
      bool ok=name=="paired";pairing=false;
      await Run(async()=>{
        var state=await api.Call("state");
        bool continued=peerId!=""&&peerId==(string)state.peerId;
        Apply(state);
        if(!ok||!paired){
          Label("Match").Text="配对未完成，请重新查找。";
          Note("未建立新连接。请确认两台电脑的校验字样一致。",true);return;
        }
        if(!continued){chatKind="mirror";ClearChat();}
        Note("配对已保存，正在验证任务连接…");
        try{await Check();}
        catch(Exception ex){
          Note("已保存配对，但暂时无法连接任务端口。请检查被控端是否接收、TCP 47661 和防火墙。"+ex.Message,true);
          return;
        }
        OpenController();
      });
      return;
    }
    if(name=="confirm"||name=="pairConfirm"){
      pairQuestion=name=="pairConfirm";approval=data.token;
      zipQuestion=!pairQuestion&&(bool)data.archive;
      Show("Trust",!zipQuestion);Show("PairDirect",pairQuestion);
      Label("ConfirmTitle").Text=zipQuestion?"允许下载整个共享项目？":pairQuestion?"确认附近电脑":"收到远程任务";
      Label("ExplainTrust").Text=pairQuestion?"请核对校验字样。配对后操控端可读取本次配对记录和已发布文件。开启直连后，每次打开本窗口都允许它按上方权限使用本机 Codex 额度，无需再次确认。":"信任仅对当前会话有效，随时可恢复逐次确认。";
      if(pairQuestion){
        if((bool)data.restored)
          Label("ExplainTrust").Text="已识别同一设备。允许配对后会恢复本项目的会话和已发布附件，旧连接将失效。请核对校验字样并重新选择权限。";
        else if(listedNames.Contains((string)data.name))
          Label("ExplainTrust").Text="名称相同，但没有匹配的已验证身份。本次会新建配对，原会话保持独立。请核对两端校验字样。";
      }
      if(zipQuestion)Label("ExplainTrust").Text="即使已经信任此电脑，每次整包下载也需要单独批准。";
      Btn("Allow").Content=zipQuestion?"仅允许本次下载":pairQuestion?"逐次确认":"允许一次";
      Btn("Trust").Content=pairQuestion?"仅本次信任":"信任此会话";
      Field("Prompt").Text=pairQuestion?data.name+"  ·  "+data.ip+((string)data.deviceId==""?"":"\n设备码  "+data.deviceId)+"\n核对  "+data.match:data.prompt;
      Field("Prompt").ScrollToHome();
      Label("Scope").Text=zipQuestion?Field("Folder").Text:"GPT-6.3 Astra  ·  极高     "+Field("Folder").Text+((bool)data.write?"  ·  项目可写":"  ·  只读");
      SetActive(!pairQuestion);Show("Confirm",true);Enable("Rail",false);Enable("Body",false);
      Get<RadioButton>("NavHost").IsChecked=true;
      if(win.WindowState==WindowState.Minimized)win.WindowState=WindowState.Normal;
      win.Activate();Btn("Deny").Focus();
    } else if(name=="dismiss"&&approval==(string)data.token){
      approval="";Show("Confirm",false);Enable("Rail",true);Enable("Body",true);Field("Prompt").Clear();SetActive(!pairQuestion&&!zipQuestion);pairQuestion=false;zipQuestion=false;
    } else if(name=="activity"){
      var d=(IDictionary<string,object>)data;
      if(d.ContainsKey("status")){
        SetActive(true);Label("Activity").Text=(string)data.device+"  ·  "+(approval==""?"正在处理请求…":"等待你确认。");
      }else{
        string detail=(string)data.detail;
        string end=detail.Split(' ').Last();
        SetActive(false);
        Label("Activity").Text=detail.StartsWith("任务中止")?detail:"最近任务 · "+Status(end)+"    "+DateTime.Now.ToString("HH:mm:ss");
        if(detail.StartsWith("任务中止"))Note(detail,true);
      }
    }else if(name=="transfer"){
      double n=Convert.ToDouble(data.bytes),total=Convert.ToDouble(data.size);
      Get<ProgressBar>("Bar").Value=total>0?n*100/total:100;
      Label("FileProgress").Text=SizeOf(n)+" / "+SizeOf(total);
    }else if(name=="warning")Note(data.message,true);
    else if(name=="exit"){Note((string)data,true);SetActive(false);receiving=false;Label("HostBadge").Text="●  接收已关闭";}
  }
  [STAThread] public static int Main(string[] args){
    if(args.Length==1&&args[0]=="--lan-image-worker")return ImageWorker.Run();
    try{
#if PREVIEW
      if(args.Length==2&&args[0]=="--verify"){
        var release=args[1]=="--online"?Release.Fetch():new Release(File.ReadAllBytes(args[1]));
        if(args[1]=="--online")WindowsRelease.Fetch().VerifySource(release);
        Console.WriteLine("Verified "+release.Version+" / newer: "+(release.Version>Release.Current)+" / build bytes: "+release.Build().Length);
        return 0;
      }
      if(args.Length==3&&args[0]=="--verify-binary"){
        WindowsRelease.SelfTest(File.ReadAllBytes(args[1]),new Release(File.ReadAllBytes(args[2])));
        return 0;
      }
      new Shell().Preview(args[0]);return 0;
#else
      Guid restart;
      pendingUpdate=Guid.TryParse(Environment.GetEnvironmentVariable("LAN_AGENT_RESTART_ID"),out restart);
      bool owns;
      using(var mutex=new Mutex(true,@"Local\LANAgent_Desktop_07",out owns)){
        if(!owns){if(!pendingUpdate)MessageBox.Show("LAN Agent 已经打开，请从任务栏切换到现有窗口。","LAN Agent");return 0;}
        var app=new Application();
        app.DispatcherUnhandledException+=(s,e)=>{e.Handled=true;if(pendingUpdate)app.Shutdown(1);else MessageBox.Show(e.Exception.Message,"LAN Agent");};
        return app.Run(new Shell().win);
      }
#endif
    }catch(Exception e){
#if PREVIEW
      Console.Error.WriteLine(e.ToString());
#else
      if(!pendingUpdate)MessageBox.Show(e.GetBaseException().Message,"LAN Agent");
#endif
      return 1;
    }
  }
 }
}
