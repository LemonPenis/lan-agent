using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows.Controls;

namespace Lan {
 internal partial class Shell {
  bool direct,paused,reconnecting,checking,settingLink;
  string peerId="",controller="";
  DateTime nextRestore=DateTime.MinValue,nextCheck=DateTime.MinValue;

  void SetupDirect(){
    Action("PairDirect",()=>Decide("direct"));
    SetupDevices();
  }
  void ApplyConnection(dynamic state){
    bool known=(bool)state.hasController;
    direct=(bool)state.direct;
    var all=(object[])state.controllers;
    controller=all.Length+" 台操控端";
    ApplyLocal(state);ApplyPeer(state);
    peerId=(string)state.peerId;
    if(receiving||direct){
      Field("Folder").Text=state.root;
      Get<RadioButton>((bool)state.write?"Writable":"ReadOnly").IsChecked=true;
    }
    if(!direct||receiving)paused=false;
    string mode=(bool)state.write?"项目可写":"只读";
    Enable("Setup",!receiving&&!direct);
    Show("Legacy",legacy&&!receiving);
    Show("TrustSaved",all.Length==1&&!receiving&&!direct);
    Label("HostStatus").Text=receiving?(direct?"直连中 · ":"接收中 · ")+mode:direct?(paused?"已暂停":"待恢复"):"未启动";
    Label("HostStatus").Foreground=ColorOf(receiving?"#087568":"#476174");
    Label("HostHelp").Text=receiving?"本机 "+state.ip+(direct?"  ·  最小化后可继续直连。":"  ·  最小化后仍可接收。"):
      direct?"下次打开窗口会自动恢复。关闭直连后可更改项目和权限。":"请使用专用项目文件夹。只读模式会限制文件写入。";
    Btn("Start").Content=receiving?(direct?"暂停接收":"停止接收"):(direct?"恢复直连":"开始接收");
    Btn("Start").ToolTip=direct?"暂停到下次打开窗口。长期停用请点“关闭直连”。":"开始前检查本机 Codex 登录";
    Label("HostBadge").Text=receiving?(direct?"●  直连已开启":"●  正在接收"):direct?(paused?"●  直连已暂停":"●  等待直连"):"●  接收已关闭";
    Label("HostBadge").Foreground=ColorOf(receiving?"#087568":"#637889");
    Label("LinkTitle").Text=known?"操控端  ·  "+all.Length+" 台":"首次配对";
    Label("CodeHint").Text=known?"可分别授权或移除。每台电脑的会话独立，项目文件共享，整包下载需单独批准。":
      receiving?"在操控端查找本机并请求连接，核对校验字样后选择“配对并开启直连”。":"开始接收后自动开放两分钟配对。";
    Show("Copy",known||receiving);
    Enable("Copy",!settingLink&&!reconnecting);
    invite=(bool)state.discovering;
    Btn("Copy").Content=invite?"停止邀请":known?"＋ 添加操控端":"允许配对";
    Show("Masked",invite);Label("Masked").Text="等待操控端查找本机  ·  2 分钟";
    Show("Rotate",known&&receiving);
    Show("Revoke",receiving&&(bool)state.temporary);
    Show("PeerBadge",paired||!known);
    RenderDevices(all);
    if(!receiving&&known&&!direct)Label("Activity").Text="已配对，可开启在线直连。";
    if(!receiving&&direct&&paused)Label("Activity").Text="已暂停，可随时恢复。";
    else if(direct&&!active)Label("Activity").Text=receiving?"按设备授权，项目 ZIP 需单独批准。":"等待恢复已授权的项目。";
  }
  async Task RestoreAfterPause(){
    reconnecting=true;Enable("Copy",false);
    try{Apply(await api.Call("resume"),true);Note("已恢复直连。");}
    catch{paused=true;throw;}
    finally{reconnecting=false;Enable("Copy",true);}
  }
  async Task RestoreDirect(bool startup){
    if(!direct||paused||reconnecting||settingLink||closing||updating||active||approval!=""||(!startup&&busy>0))return;
    if(!startup&&DateTime.UtcNow<nextRestore)return;
    reconnecting=true;
    if(!receiving){Enable("Start",false);Enable("Copy",false);Label("Activity").Text="正在恢复直连…";}
    nextRestore=DateTime.UtcNow.AddSeconds(10);
    string failure=null;
    try{
      var state=await api.Call(startup?"resume":"network");
      if(closing||state==null)return;
      Apply(state,true);
      if(receiving)Note("已恢复直连  ·  "+controller+"  ·  "+state.ip);
    }catch(Exception ex){
      if(closing)return;
      nextRestore=DateTime.UtcNow.AddSeconds(30);
      failure=ex.Message;
    }finally{
      reconnecting=false;
      if(!closing){Enable("Start",true);Enable("Copy",true);}
    }
    if(failure!=null&&!closing){
      try{Apply(await api.Call("state"),true);}catch{}
      Label("Activity").Text="直连暂不可用，请检查项目、网卡及 Codex 登录。";
      Note("直连未恢复。"+failure,true);
    }
  }
  // Status checks never create a chat or submit a model request.
  async Task ProbePeer(){
    if(checking||!paired||closing||busy>0||DateTime.UtcNow<nextCheck)return;
    nextCheck=DateTime.UtcNow.AddSeconds(8);
    checking=true;
    string id=peerId;
    try{
      var info=await api.Call("status");
      if(id!=peerId||closing)return;
      DisplayPeer(info);
    }catch{
      if(id==peerId&&!closing)PeerOffline();
    }finally{checking=false;}
  }
  void PeerOffline(){
    Label("PeerInfo").Text="已保存配对，任务端口暂时不可达。请检查被控端是否正在接收，地址有变化时可点“修复地址”。";
    Label("PeerBadge").Text="●  等待被控端上线";
    Label("PeerBadge").Foreground=ColorOf("#637889");
  }
  void DisplayPeer(dynamic info){
    var values=(IDictionary<string,object>)info;
    bool automatic=values.ContainsKey("direct")&&(bool)values["direct"];
    if(values.ContainsKey("deviceName"))Label("Peer").Text=(string)values["deviceName"];
    Label("PeerInfo").Text=(automatic?"在线直连":"在线")+"  ·  "+((string)info.mode=="read-only"?"只读":"项目可写")+((bool)info.busy?"  ·  任务进行中":"  ·  空闲");
    Label("PeerBadge").Text=automatic?"●  被控端可直连":"●  被控端在线";
    Label("PeerBadge").Foreground=ColorOf("#087568");
  }
 }
}
