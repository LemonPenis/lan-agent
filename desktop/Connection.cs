using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Controls;

namespace Lan {
 internal partial class Shell {
  bool peerPaused,peerLost,resumingPeer;

  void SetupConnection(){
    Action("ExportLog",ExportLog);
    Action("Reconnect",ResumePeer);
    Action("ChatReconnect",ResumePeer);
    Action("PausePeer",async()=>{
      if(resumingPeer||downloading||preparing||sending||refreshing||pairing)
        throw new Exception("请等待当前连接、发送或同步完成。");
      var state=await api.Call("pausePeer");
      ApplyPeer(state);
      Note("本窗口已暂停会话收发，仍保持在线。正在执行的远程任务不会中止。");
    });
  }

  async Task ExportLog(){
    var save=new Microsoft.Win32.SaveFileDialog{
      Title="保存脱敏诊断日志",FileName="LAN-Agent-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".txt",
      Filter="脱敏日志 (*.txt)|*.txt",DefaultExt=".txt",AddExtension=true,OverwritePrompt=false
    };
    if(save.ShowDialog(win)!=true)return;
    if(!String.Equals(Path.GetExtension(save.FileName),".txt",StringComparison.OrdinalIgnoreCase))
      throw new Exception("请选择新的 .txt 文件。");
    string report=await api.Call("export");
    try{
      using(var file=new FileStream(save.FileName,FileMode.CreateNew,FileAccess.Write,FileShare.None))
      using(var writer=new StreamWriter(file,new UTF8Encoding(true)))writer.Write(report);
    }catch(IOException){throw new Exception("无法创建日志，请换一个未使用的文件名或可写位置。");}
    Note("已保存本机脱敏日志。排查连接问题时，请在另一台电脑也导出一份。");
  }

  void RenderConnection(dynamic status){
    bool wasPaused=peerPaused,wasLost=peerLost;
    string phase=status==null?"checking":(string)status.state;
    peerPaused=status!=null&&(bool)status.paused;
    peerLost=phase=="offline"||phase=="retrying";
    bool online=phase=="online";
    Show("PeerOptions",paired&&!pairing);
    Show("PausePeer",paired&&!peerPaused);
    Show("GoChat",!peerPaused);
    Label("ResumeText").Text=peerPaused?"已暂时断开，会话和草稿已保留。":"连接中断，正在自动重试。不会重新发送任务。";
    if(online)mediaReadOnly=(string)status.mode!="workspace-write";
    else if(!paired)mediaReadOnly=false;
    if(wasPaused!=peerPaused||wasLost!=peerLost)UpdateComposer();else UpdateMediaChoice();
    if(online&&!peerPaused&&(wasPaused||wasLost))QueueGallery();
    string badge,details;
    if(!paired){badge="尚未配对";details="请先连接被控端。";}
    else if(peerPaused){badge="会话已暂停";details="本窗口已暂时断开。点击“一键续连”恢复会话。";}
    else if(online){
      badge=(bool)status.direct?"被控端可直连":"被控端在线";
      details=((bool)status.direct?"已允许直连":"已连接")+"  ·  "+((string)status.mode=="read-only"?"只读":"项目可写")+((bool)status.busy?"  ·  忙碌":"  ·  空闲");
    }else if(peerLost){
      badge=phase=="retrying"?"正在重试":"等待被控端";
      details=(string)status.reason+" 已保留配对，后台会自动重试。";
    }else{badge="正在检查连接";details="已保存配对，正在核对被控端连接。";}
    Label("PeerInfo").Text=details;
    Label("ChatBadge").Text=paired?"●  "+badge:receiving?"●  本机接收中":"●  尚未连接";
    Label("PeerBadge").Text="●  "+badge;
    Label("PeerBadge").Foreground=ColorOf(online&&!peerPaused?"#087568":"#637889");
  }

  async Task Check(){
    string id=peerId;
    Exception failure=null;
    try{await api.Call("status");}catch(Exception ex){failure=ex;}
    if(closing)return;
    var state=await api.Call("state");
    if(id!=peerId||id!=(string)state.peerId)return;
    ApplyPeer(state);
    if(failure!=null)throw failure;
  }
  async Task ResumePeer(){
    if(resumingPeer||pairing||!paired)return;
    string id=peerId;
    resumingPeer=true;
    Enable("Reconnect",false);Enable("ChatReconnect",false);Enable("Forget",false);
    Enable("Pair",false);Enable("Repair",false);Enable("VerifyAddress",false);
    Note("正在用原配对验证被控端…");
    try{
      var state=await api.Call("reconnect");
      if(closing||id!=peerId||id!=(string)state.peerId)return;
      ApplyPeer(state);
      if(page!="Chat"||!Outgoing)OpenController();
      else await Refresh(true,false,current!=""&&!archived?current:"");
      Note("已续连。可选择原会话继续，未重发任务。");
    }finally{
      resumingPeer=false;
      Enable("Reconnect",true);Enable("ChatReconnect",true);Enable("Forget",true);
      Enable("Pair",true);Enable("Repair",true);Enable("VerifyAddress",true);
    }
  }
 }
}
