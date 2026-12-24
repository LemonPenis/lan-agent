using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace Lan {
 internal partial class Shell {
  string machine="",deviceList="",environment="",network="",pluginMessage="";
  readonly HashSet<string> listedNames=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
  bool pairing,diagnosing,readingDevices;
  DateTime nextDevices=DateTime.MinValue;
  void SetupDevices(){
    Btn("Repair").Click+=(s,e)=>{
      Show("RepairPane",!Shown("RepairPane"));
      if(Shown("RepairPane")){Field("RepairIP").Focus();Field("RepairIP").SelectAll();}
    };
    Action("VerifyAddress",async()=>{
      Note("正在验证已配对的被控端…");
      Apply(await api.Call("repair",new{ip=Field("RepairIP").Text.Trim()}));
      Show("RepairPane",false);await Check();Note("已验证并保存被控端的新地址。");
    });
    Btn("EditName").Click+=(s,e)=>{
      Get<RadioButton>("NavGuide").IsChecked=true;
      Field("Alias").Focus();Field("Alias").SelectAll();
    };
    Action("SaveName",async()=>{
      var state=await api.Call("rename",new{name=Field("Alias").Text});
      Apply(state);
      Field("Alias").Text=machine;
      Note("名称已保存。已连接的电脑会在下次检查状态时看到新名称。");
      if(paired&&!pairing)await Check();
    });
    Btn("GuideHost").Click+=(s,e)=>Get<RadioButton>("NavHost").IsChecked=true;
    Btn("GuidePair").Click+=(s,e)=>OpenController();
    Btn("NoPlugin").Click+=(s,e)=>OpenController();
    Action("GuideCheck",()=>Inspect(false));
    Action("Diagnose",()=>Inspect(false));
    Action("Install",async()=>{
      if(Confirm("将 LAN Agent 本地插件安装到当前 Windows 用户的 Codex 中。继续吗？"))await Inspect(true);
    });
  }
  void OpenController(){
    if(paired&&!Outgoing){chatKind="mirror";ClearChat();RestoreDraft();}
    Get<RadioButton>(paired?"NavChat":"NavPair").IsChecked=true;
  }
  async Task Inspect(bool install){
    if(diagnosing)return;
    diagnosing=true;Enable("Install",false);Enable("Diagnose",false);
    string progress=install?"正在注册插件并核对版本…":"正在检测本机 Codex 和插件注册状态…";
    Note(progress);Label("GuideStatus").Text=environment+"   "+progress;
    Label("PluginState").Text=progress;Show("PluginHelp",false);
    try{
      var state=await api.Call(install?"install":"diagnose");
      ApplyLocal(state);
      installed=(string)state.plugin=="0.7.3";
      string current=(string)state.plugin;
      pluginMessage=(string)state.version+"  ·  "+(current==""?"未安装操控端插件":("插件 "+current+((bool)state.enabled?"  ·  已启用":"  ·  待启用")));
      Btn("Install").Content=installed?"重新安装":current==""?"安装插件":"更新插件";
      string next=current==""?"可直接使用独立窗口。被控端请在开始接收前登录 Codex。":
        !(bool)state.enabled?"请在 Codex 的插件管理中启用 LAN Agent。":
        !installed?"检测到旧版，可点“更新插件”。":"重新打开 Codex，在新会话中使用 $lan-agent。";
      Label("PluginHelp").Text=next;Label("PluginHelp").Foreground=ColorOf("#476174");
      Note(install?"已核对注册结果。"+next:"检测完成。"+next);
    }catch(Exception error){
      pluginMessage="未能核对 Codex 插件";
      Label("PluginHelp").Text=error.Message;
      Label("PluginHelp").Foreground=ColorOf("#AF343A");
      Note(error.Message,true);
    }finally{
      Label("PluginState").Text=pluginMessage;
      Label("GuideStatus").Text=environment+"\n"+pluginMessage+"。"+Label("PluginHelp").Text;
      Show("PluginHelp",true);Enable("Install",true);Enable("Diagnose",true);diagnosing=false;
    }
  }
  void ApplyLocal(dynamic state){
    string next=(string)state.name;
    if(machine==""||Field("Alias").Text==machine)Field("Alias").Text=next;
    machine=next;
    Label("Machine").Text=machine;Label("ChatMachine").Text=machine;
    Label("Machine").ToolTip=Label("ChatMachine").ToolTip=machine+"  ·  设备码 "+state.deviceId;
    int n=((object[])state.ips).Length;
    network=n==0?"未找到内网地址":"已检测到 "+n+" 个内网地址";
    Label("LocalNetwork").Text="设备码  "+state.deviceId+"    ·    "+network;
    environment="Node.js "+state.node+"   ·   "+network;
    if(!diagnosing&&pluginMessage==""){
      Label("PluginState").Text="点“检测并核对注册”查看 Codex 实际加载的插件版本。";
      Label("GuideStatus").Text=environment+(n==0?"。请连接家庭或办公网络后重试。":"。已可使用独立窗口。被控端还需登录 Codex。");
    }
  }
  void ApplyPeer(dynamic state){
    pairing=(bool)state.pairing;
    Label("Peer").Text=String.IsNullOrEmpty((string)state.peerName)?"已配对的被控端":(string)state.peerName;
    Label("PeerAddress").Text=paired?"局域网地址  ·  "+state.peer+((string)state.peerDeviceId==""?"":"     设备码  "+state.peerDeviceId):"";
    if(!pairing){
      Label("Match").FontSize=13;
      Label("Match").Text=paired?"已有配对请先点“一键续连”。只有首次连接或更换电脑才需要邀请。":"首次在被控端点“开始接收”，再查找电脑。";
    }
    if(!paired||pairing){Show("RepairPane",false);Field("RepairIP").Clear();}
    Show("PairedCard",paired);
    Show("PeerActions",paired&&!pairing);
    RenderConnection(paired?state.connection:null);
  }
  void RenderDevices(object[] list){
    if(list.Length>0)Label("LinkTitle").Text="操控端配对  ·  "+list.Length+" 条";
    string key=String.Join("|",list.Select(x=>{
      dynamic c=x;
      return String.Join("/",new object[]{c.id,c.name,c.ip,c.deviceId,c.auto,c.temporary,c.online,c.busy,c.windowOpen,c.paused,c.online?0L:(long)c.seen,receiving});
    }));
    if(deviceList==key)return;
    deviceList=key;
    // Names flag possible duplicates, but only the stored pairing ID is used for actions.
    listedNames.Clear();
    var duplicates=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    foreach(dynamic c in list)if(!listedNames.Add((string)c.name))duplicates.Add((string)c.name);
    var panel=Get<StackPanel>("Controllers");panel.Children.Clear();
    foreach(dynamic c in list){
      string id=c.id,name=c.name,ip=c.ip;
      bool enabled=c.auto,online=c.online,busyNow=c.busy;
      string number="#"+(panel.Children.Count+1);
      bool duplicate=duplicates.Contains(name);
      string address=String.IsNullOrEmpty(ip)?"暂无地址":(receiving&&online?"当前地址 ":"上次地址 ")+ip;
      string status=!receiving?"未接收":busyNow?"忙碌":online?((bool)c.windowOpen?"在线":"近期活跃"):(long)c.seen>0?"连接中断":"等待联系";
      string code=String.IsNullOrEmpty((string)c.deviceId)?"":"    ·    设备码 "+(string)c.deviceId;
      string target=number+"  「"+name+"」"+code+"\n"+status+"  ·  "+address;
      if(duplicate)target+="\n存在同名配对，请核对序号和地址。";
      var line=new DockPanel{LastChildFill=true,Margin=new Thickness(0,5,0,5)};
      var remove=new Button{Content="移除",Foreground=ColorOf("#AC3937"),Padding=new Thickness(11,6,11,6),Margin=new Thickness(8,0,0,0),VerticalAlignment=VerticalAlignment.Center};
      var toggle=new Button{Content=enabled?"关闭直连":"开启直连",Padding=new Thickness(12,6,12,6),VerticalAlignment=VerticalAlignment.Center};
      if(!enabled)toggle.Style=(Style)win.FindResource("Primary");
      remove.Click+=async(s,e)=>await Run(()=>ManageDevice(id,name,target,"remove"));
      toggle.Click+=async(s,e)=>await Run(()=>ManageDevice(id,name,target,enabled?"confirm":"direct"));
      DockPanel.SetDock(remove,Dock.Right);line.Children.Add(remove);
      DockPanel.SetDock(toggle,Dock.Right);line.Children.Add(toggle);
      var badge=Text("●  "+status,12,busyNow?"#A65A18":online?"#087568":"#748592");
      badge.VerticalAlignment=VerticalAlignment.Center;badge.Margin=new Thickness(10,0,18,0);
      DockPanel.SetDock(badge,Dock.Right);line.Children.Add(badge);
      var details=new StackPanel{VerticalAlignment=VerticalAlignment.Center};
      var heading=new DockPanel();
      var index=Text(number,12,"#62798A");
      index.ToolTip="对应诊断日志中的操控端序号，移除配对后会重新编号。";
      index.Margin=new Thickness(0,0,9,0);index.VerticalAlignment=VerticalAlignment.Center;
      DockPanel.SetDock(index,Dock.Left);heading.Children.Add(index);
      if(duplicate){
        var warning=Text("同名 · 不同配对",12,"#90571A");
        warning.ToolTip="每条配对有独立的授权和会话。请核对最近地址和在线状态，不能只凭名称判断设备。";
        warning.Margin=new Thickness(6,0,4,0);warning.VerticalAlignment=VerticalAlignment.Center;
        DockPanel.SetDock(warning,Dock.Right);heading.Children.Add(warning);
      }
      var title=Text(name,14,"#193747");title.FontWeight=FontWeights.SemiBold;
      title.TextWrapping=TextWrapping.NoWrap;title.TextTrimming=TextTrimming.CharacterEllipsis;title.ToolTip=target;
      heading.Children.Add(title);details.Children.Add(heading);
      string last="";
      if(receiving&&!online&&(long)c.seen>0)
        last="   ·   上次联系 "+new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds((long)c.seen).ToLocalTime().ToString("HH:mm:ss");
      if((bool)c.paused)last="   ·   会话暂停";
      var sub=Text((enabled?"已允许直连":(bool)c.temporary?"临时信任":"逐次确认")+"   ·   "+address+code+last,12,"#62798A");
      sub.Margin=new Thickness(0,3,0,0);details.Children.Add(sub);line.Children.Add(details);
      panel.Children.Add(new Border{BorderBrush=ColorOf("#E5EBF0"),BorderThickness=new Thickness(0,1,0,0),Padding=new Thickness(0,5,0,2),Child=line});
    }
  }
  async Task ManageDevice(string id,string name,string target,string mode){
    if(settingLink||reconnecting||active||approval!=""||busy>1)throw new Exception("请等待当前操作完成。");
    if(mode=="direct"){
      string access=IsChecked("Writable")?"可读写项目并接收原件":"只读";
      if(!Confirm("允许以下配对在线直连？\n\n"+target+"\n\n"+Field("Folder").Text+"\n权限为"+access+"。\n\n以后打开本窗口，这台电脑就可以直接使用本机 Codex 额度。整包下载仍需单独确认。"))return;
      if(!receiving){
        if(direct){paused=false;await RestoreAfterPause();}
        else{await Start(false,true,id);return;}
      }
    }
    if(mode=="remove"&&!Confirm("移除以下配对并立即撤销其访问权限？\n\n"+target+"\n\n其他配对和历史记录将保留。"))return;
    Apply(await api.Call("manage",new{id,action=mode}));
    string message=mode=="remove"?"已移除此配对。":mode=="direct"?"已开启直连。":"已恢复逐次确认。";
    Label("Activity").Text=name+"  ·  "+message;Note(message);
  }
  async Task RefreshDevices(){
    if(readingDevices||closing||updating||!ready||settingLink||reconnecting||DateTime.UtcNow<nextDevices)return;
    nextDevices=DateTime.UtcNow.AddSeconds(3);readingDevices=true;
    try{
      var state=await api.Call("state");
      if(closing)return;
      if(receiving)RenderDevices((object[])state.controllers);
      if((string)state.peerId!=peerId&&!sending&&!preparing&&!downloading){
        Apply(state);chatKind=paired?"mirror":"inbox";ClearChat();
        Note(paired?"已读取新的配对，请核对被控端名称。":"已解除配对。");
      }else if((string)state.peerId==peerId&&!pairing&&!resumingPeer)ApplyPeer(state);
      if(receiving)Show("Revoke",(bool)state.temporary);
    }catch(Exception ex){if(!closing)Note(ex.Message,true);}
    finally{readingDevices=false;}
  }
 }
}
