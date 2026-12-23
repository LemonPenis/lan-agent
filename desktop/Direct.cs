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
    Action("AutoLink",async()=>{
      if(settingLink||reconnecting||active||approval!=""||busy>1)throw new Exception("请等待当前操作完成。");
      if(direct){
        Apply(await api.Call("revoke"));
        paused=false;
        Label("Activity").Text=receiving?"直连已关闭，新任务需确认。":"已关闭自动接收。";
        Note("直连已关闭，已保留配对。");
        return;
      }
      string mode=IsChecked("Writable")?"可读写项目并接收原件":"只读";
      if(!Confirm("为"+controller+"开启在线直连？\n\n"+Field("Folder").Text+"\n权限为"+mode+"。\n\n以后每次打开本窗口，这台电脑即可直接使用本机 Codex 额度，无需逐次确认。整个项目的 ZIP 仍需单独批准。"))return;
      if(!receiving)await Start(false,true);
      else Apply(await api.Call("enableDirect"));
      if(direct){paused=false;Note("在线直连已开启，下次打开窗口会自动恢复。");}
    });
  }
  void ApplyConnection(dynamic state){
    bool known=(bool)state.hasController;
    direct=(bool)state.direct;
    controller=String.IsNullOrEmpty((string)state.controller)?"已配对电脑":(string)state.controller;
    peerId=(string)state.peerId;
    if(receiving||direct){
      Field("Folder").Text=state.root;
      Get<RadioButton>((bool)state.write?"Writable":"ReadOnly").IsChecked=true;
    }
    if(!direct||receiving)paused=false;
    string mode=(bool)state.write?"项目可写":"只读";
    Enable("Setup",!receiving&&!direct);
    Show("Legacy",legacy&&!receiving);
    Show("TrustSaved",known&&!receiving&&!direct);
    Label("HostStatus").Text=receiving?(direct?"直连中 · ":"接收中 · ")+mode:direct?(paused?"已暂停":"待恢复"):"未启动";
    Label("HostStatus").Foreground=ColorOf(receiving?"#087568":"#476174");
    Label("HostHelp").Text=receiving?"本机 "+state.ip+(direct?"  ·  最小化后可继续直连。":"  ·  最小化后仍可接收。"):
      direct?"下次打开窗口会自动恢复。关闭直连后可更改项目和权限。":"请使用专用项目文件夹。只读模式会限制文件写入。";
    Btn("Start").Content=receiving?(direct?"暂停接收":"停止接收"):(direct?"恢复直连":"开始接收");
    Btn("Start").ToolTip=direct?"暂停到下次打开窗口。长期停用请点“关闭直连”。":"开始前检查本机 Codex 登录";
    Label("HostBadge").Text=receiving?(direct?"●  直连已开启":"●  正在接收"):direct?(paused?"●  直连已暂停":"●  等待直连"):"●  接收已关闭";
    Label("HostBadge").Foreground=ColorOf(receiving?"#087568":"#637889");
    Label("LinkTitle").Text=known?"在线直连":"首次配对";
    Label("CodeHint").Text=direct?"只允许下方电脑直接使用本项目。关闭直连后，后续任务恢复逐次确认。":
      known?"首次开启后，每次打开窗口都自动接收这台电脑的会话，无需邀请和逐次确认。":
      receiving?"在操控端查找本机并请求连接，核对校验字样后选择“配对并开启直连”。":"开始接收时自动开放两分钟配对。完成一次配对后即可开启直连。";
    Show("AutoLink",known);Btn("AutoLink").Content=direct?"关闭直连":"开启直连";
    Show("Copy",!known);Enable("Copy",receiving);
    Show("Rotate",known&&receiving);
    Show("Revoke",!direct&&receiving&&(bool)state.trusted);
    Show("PairedCard",paired);Show("PeerBadge",paired||!known);
    Label("Masked").Text=known?controller:invite?"等待附近电脑 · 2 分钟":receiving?"等待配对":"尚未启用";
    if(!receiving&&known&&!direct)Label("Activity").Text="已配对，可开启在线直连。";
    if(!receiving&&direct&&paused)Label("Activity").Text="已暂停，可随时恢复。";
    else if(direct&&!active)Label("Activity").Text=receiving?"免逐次确认，项目 ZIP 需单独批准。":"等待恢复已授权的项目。";
  }
  async Task RestoreAfterPause(){
    reconnecting=true;Enable("AutoLink",false);
    try{Apply(await api.Call("resume"),true);Note("已恢复直连。");}
    catch{paused=true;throw;}
    finally{reconnecting=false;Enable("AutoLink",true);}
  }
  async Task RestoreDirect(bool startup){
    if(!direct||paused||reconnecting||settingLink||closing||updating||active||approval!=""||(!startup&&busy>0))return;
    if(!startup&&DateTime.UtcNow<nextRestore)return;
    reconnecting=true;
    if(!receiving){Enable("Start",false);Enable("AutoLink",false);Label("Activity").Text="正在恢复直连…";}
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
      if(!closing){Enable("Start",true);Enable("AutoLink",true);}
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
    Label("PeerInfo").Text="暂时离线，窗口会自动重试。已配对的电脑无需再次查找。";
    Label("PeerBadge").Text="●  等待被控端上线";
    Label("PeerBadge").Foreground=ColorOf("#637889");
  }
  void DisplayPeer(dynamic info){
    var values=(IDictionary<string,object>)info;
    bool automatic=values.ContainsKey("direct")&&(bool)values["direct"];
    Label("PeerInfo").Text=(automatic?"在线直连":"在线")+"  ·  "+((string)info.mode=="read-only"?"只读":"项目可写")+((bool)info.busy?"  ·  任务进行中":"  ·  空闲");
    Label("PeerBadge").Text=automatic?"●  被控端可直连":"●  被控端在线";
    Label("PeerBadge").Foreground=ColorOf("#087568");
  }
 }
}
