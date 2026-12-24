using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Input;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Collections.Generic;
namespace Lan {
 internal partial class Shell {
  bool refreshing,downloading,sending,filling;
  string current="",archive="",updated="",signature="",lastDir="";
  bool archived,locked;
  StackPanel liveReply;
  string partialText="",selectedTitle="";
  int ticks;
  bool Outgoing{get{return chatKind=="mirror";}}
  string Kind{get{return Outgoing?"mirror":"inbox";}}
  static string Status(string s){
    switch(s){
      case "completed":return "已完成"; case "running":return "执行中";case "uploading":return "接收原件"; case "confirming":return "等待确认";
      case "failed":return "执行失败";case "declined":return "已拒绝";case "stopped":return "已停止";
      case "interrupted":return "已中断";case "native":return "原生副本";default:return "状态已更新";
    }
  }
  static string SizeOf(double n){
    var units=new[]{"B","KB","MB","GB","TB"};int index=0;
    while(n>=1024&&index<4){n/=1024;index++;}
    return n.ToString("0.#")+" "+units[index];
  }
  static TextBlock Text(string value,double size,string color){
    return new TextBlock{Text=value,FontSize=size,Foreground=ColorOf(color),TextWrapping=TextWrapping.Wrap};
  }
  static void OpenFolder(string path){
    if(!Directory.Exists(path))throw new Exception("找不到该目录。");
    Process.Start(new ProcessStartInfo{FileName=path,UseShellExecute=true});
  }
  void SetChatTitle(string title){
    string clean=title.Replace("\n"," ").Trim();
    EmojiText(Label("ChatTitle"),clean);Label("ChatTitle").ToolTip=clean;
  }
  void SetupChat(){
    SetupMedia();
    Action("ProjectZip",DownloadProject);
    Get<DockPanel>("Conversation").SizeChanged+=(s,e)=>Show("Shortcut",e.NewSize.Width>505);
    SetupHistory();
    SetupGallery();
    Action("Sync",async()=>{
      bool online=paired;
      if(current!=""){ClearPictures();updated="refresh";}
      if(!online)Note("已重新读取本机记录。");
      await Refresh(online,true);
    });
    Action("CancelRemote",async()=>{
      await api.Call("cancelRemote",new{id=current,archive});
      Note("已向被控端请求停止。");await Refresh(true);
    });
    Action("Send",Send);
    Action("Pause",async()=>{await api.Call("cancelDownloads");});
    Btn("Reveal").Click+=(s,e)=>OpenFolder(lastDir);
    Field("Draft").PreviewKeyDown+=async(s,e)=>{
      if(e.Key==Key.Enter&&(Keyboard.Modifiers==ModifierKeys.None||Keyboard.Modifiers==ModifierKeys.Control)&&Btn("Send").IsEnabled&&!sending&&!e.IsRepeat){
        e.Handled=true;await Run(Send,"Send");
      }
    };
    poll.Tick+=async(s,e)=>{
      if(closing||refreshing||sending||preparing||updating||downloading)return;
      await RestoreDirect(false);
      if(closing||updating||refreshing)return;
      if(!locked&&++ticks%4!=0)return;
      bool auto=autoSync&&paired&&!peerPaused&&!pairing;
      string follow=page=="Chat"&&paired&&!peerPaused&&!pairing&&!peerLost?FollowId():"";
      try{
        if(auto||page=="Chat")await Refresh(auto||follow!="",false,auto?"":follow);
      }catch(Exception err){Note(err.Message,true);}
    };
    poll.Interval=TimeSpan.FromMilliseconds(1000);
    ClearChat();
  }
  void UpdateComposer(){
    Show("Composer",Outgoing&&paired&&!archived&&!readingChat&&!peerPaused&&!pairing);
    Show("ResumeBanner",Outgoing&&paired&&!pairing&&(peerPaused||peerLost));
    Enable("Send",!locked&&!sending&&!preparing);
    UpdateMediaChoice();
    Show("ProjectZip",Outgoing&&paired&&!archived&&!peerPaused&&!pairing);
    Btn("New").ToolTip=paired?"新会话  Ctrl + N":"先连接一台被控端";
    Btn("New").Content=!paired?"去连接电脑":drafts.ContainsKey(peerId+"||")?"继续新会话草稿":"＋ 新会话";
  }
  void ClearChat(){
    ++viewEpoch;readingChat=false;ClearPictures();
    current=archive=updated=signature=partialText=selectedTitle=selectedDevice="";
    ClearMedia();
    Label("ChatState").Text=paired&&Outgoing?Label("Peer").Text+"  ·  被控端 Codex":"本机会话记录";
    archived=locked=false;
    Get<ListBox>("Chats").Items.Clear();Show("NoChats",true);
    Show("CancelRemote",false);
    Field("Draft").Clear();
    SetChatTitle(Outgoing&&paired?"新会话":"所有会话");
    var view=Get<StackPanel>("Messages");view.Children.Clear();
    var intro=new StackPanel{Margin=new Thickness(0,80,0,24),HorizontalAlignment=HorizontalAlignment.Center};
    var icon=Text("\uE8BD",24,"#087568");icon.FontFamily=new FontFamily("Segoe MDL2 Assets");icon.HorizontalAlignment=HorizontalAlignment.Center;
    intro.Children.Add(new Border{Child=icon,CornerRadius=new CornerRadius(16),Padding=new Thickness(16),Background=ColorOf("#E4F4EF"),HorizontalAlignment=HorizontalAlignment.Center});
    var header=Text(!Outgoing?"本机会话记录":paired?"今天想让 Codex 做什么？":"连接一台电脑",21,"#173B41");
    header.FontWeight=FontWeights.SemiBold;header.Margin=new Thickness(0,15,0,8);header.TextAlignment=TextAlignment.Center;intro.Children.Add(header);
    var lead=Text(!Outgoing?"从左侧选择会话，查看消息和生成的文件。":paired?"任务由「"+Label("Peer").Text+"」执行。可以直接输入，或拖入图片和视频。":"请先完成配对，也可以从左侧查看历史记录。",13,"#657D8A");
    lead.TextAlignment=TextAlignment.Center;intro.Children.Add(lead);view.Children.Add(intro);
    UpdateComposer();
  }
  async Task Send(){
    if(sending||preparing||locked||!Shown("Composer"))return;
    string prompt=Field("Draft").Text;
    if(String.IsNullOrWhiteSpace(prompt)) {
      if(chosen.Count==0)throw new Exception("请输入消息，或添加图片和视频。");
      prompt="请分析附件中的画面。";
    }
    sending=true;ToggleInput(false);Note("正在发送消息…");
    try{
      var media=chosen.Select(x=>x.item).ToArray();
      var sources=chosen.Select(x=>x.path).ToArray();
      bool previewOnly=mediaReadOnly;
      if(chosen.Count>0&&OriginalPolicy(previewOnly)!="none"){
        var info=await api.Call("status");
        if(closing)return;
        previewOnly=(string)info.mode!="workspace-write";
      }
      string policy=OriginalPolicy(previewOnly);
      bool originals=policy!="none";
      string saveKind=originals?policy:"";
      var result=await api.Call("ask",new{id=current,archive,prompt,media,sources,originals,saveKind,peerId});
      ++viewEpoch;
      current=result.id;archive=peerId;updated="";signature="";locked=true;
      Field("Draft").Clear();Field("Search").Clear();ClearMedia();
      if(filter=="inbox")SetFilter("");
      Note(previewOnly&&media.Length!=0?"被控端只读，本次已发送预览。":"");
      while(refreshing&&!closing)await Task.Delay(60);
      if(!closing)await Refresh(false);
    }finally{
      sending=false;ToggleInput(true);Show("UploadPanel",false);Field("Draft").Focus();UpdateComposer();
    }
  }
  async Task Refresh(bool online,bool showResult=false,string focus=""){
    if(refreshing)return;
    refreshing=true;
    try{
      if(online&&(peerPaused||pairing)){
        if(showResult)Note("会话已暂停，请先续连或完成配对。");
        online=false;
      }
      if(online)try{
        await api.Call("sync",new{id=focus});
        if(showResult)Note("本机副本已更新。");
      }catch(Exception e){
        Note("同步未完成，当前显示本机记录。"+e.Message,true);
        if(page!="Chat")return;
        online=false;
      }
      if(page!="Chat")return;
      int epoch=viewEpoch;
      var sent=api.Call("list",new{kind="mirror"});
      var received=api.Call("list",new{kind="inbox"});
      await Task.WhenAll(sent,received);
      if(epoch!=viewEpoch||closing||page!="Chat")return;
      DisplayRows((object[])sent.Result,(object[])received.Result);
      if(current!=""&&archive!=""&&!readingChat)await Read();
    }finally{refreshing=false;}
  }
  async Task Read(){
    string id=current,group=archive,kind=Kind;int epoch=viewEpoch;
    var answer=await api.Call("read",new{id,archive=group,kind});
    if(epoch!=viewEpoch||id!=current||group!=archive||kind!=Kind||(updated==(string)answer.updated&&partialText==(string)answer.partial&&archived==(!(bool)answer.current||(string)answer.status=="native")))return;
    if(liveReply!=null&&updated==(string)answer.updated&&locked){
      var scroll=Get<ScrollViewer>("Timeline");
      bool follow=scroll.ScrollableHeight-scroll.VerticalOffset<60;
      partialText=answer.partial;liveReply.Children.Clear();
      if(partialText!="")liveReply.Children.Add(Markdown(partialText));
      if(follow)scroll.ScrollToEnd();
      return;
    }
    DrawMessages(answer,id,group);
  }
  void DrawMessages(dynamic answer,string id,string group){
    var scroll=Get<ScrollViewer>("Timeline");
    bool follow=updated==""||scroll.ScrollableHeight-scroll.VerticalOffset<60;
    double previous=scroll.VerticalOffset;
    updated=answer.updated;partialText=answer.partial;
    archived=!(bool)answer.current||(string)answer.status=="native";
    string status=answer.status;
    locked=status=="running"||status=="confirming"||status=="uploading";
    Show("CancelRemote",Outgoing&&!archived&&locked&&paired);UpdateComposer();
    Label("ChatState").Text=(Outgoing?(archived?"发出":Label("Peer").Text+"  ·  被控端 Codex"):"本机接收"+(String.IsNullOrEmpty(selectedDevice)?"":"  ·  "+selectedDevice))+"  ·  "+(archived?"历史 · ":"")+Status(status);
    SetChatTitle(selectedTitle);
    StartGallery();
    var panel=Get<StackPanel>("Messages");panel.Children.Clear();liveReply=null;
    foreach(dynamic msg in answer.messages){
      string role=msg.role;
      bool user=role=="user",agent=role=="agent";
      var box=new StackPanel{Margin=new Thickness(0,6,0,15)};
      string content=user?(string)msg.text:System.Text.RegularExpressions.Regex.Replace((string)msg.text,@"(?m)^LAN_FILE: lanagent://[^\r\n]+","").Trim();
      foreach(dynamic f in msg.files)content=content.Replace("lanagent://"+id+"/"+f.id,(string)f.name);
      var header=new DockPanel{Margin=new Thickness(0,0,0,6)};
      string stamp=DateTime.Parse((string)msg.at).ToLocalTime().ToString("HH:mm");
      if(user){
        box.HorizontalAlignment=HorizontalAlignment.Right;box.Margin=new Thickness(45,7,0,16);
        var bubble=new StackPanel();
        var cards=new WrapPanel();
        foreach(dynamic m in msg.media)cards.Children.Add(MediaTile((string)m.name,(string)m.thumb,Convert.ToInt64(m.size),(string)m.kind=="video",(int)m.count,null));
        bubble.Children.Add(cards);
        bubble.Children.Add(QuestionText(content));
        box.Children.Add(new Border{CornerRadius=new CornerRadius(16,16,4,16),Background=ColorOf("#E4F3EE"),Padding=new Thickness(14,10,14,10),Child=bubble,HorizontalAlignment=HorizontalAlignment.Right});
        var actions=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
        var time=Text((Outgoing?"我":"操控端")+"  ·  "+stamp,11,"#78909B");time.Margin=new Thickness(0,0,5,0);time.VerticalAlignment=VerticalAlignment.Center;actions.Children.Add(time);
        var copy=CopyAction(content,false);copy.ToolTip="复制消息";actions.Children.Add(copy);box.Children.Add(actions);
      }else if(agent){
        var copy=CopyAction(content,false);DockPanel.SetDock(copy,Dock.Right);header.Children.Add(copy);
        var symbol=Text("\uE950",14,"#FFFFFF");symbol.FontFamily=new FontFamily("Segoe MDL2 Assets");symbol.VerticalAlignment=VerticalAlignment.Center;symbol.HorizontalAlignment=HorizontalAlignment.Center;
        header.Children.Add(new Border{Width=25,Height=25,Background=ColorOf("#087568"),CornerRadius=new CornerRadius(8),Child=symbol,Margin=new Thickness(0,0,8,0)});
        var who=Text(Outgoing?"被控端 Codex":"本机 Codex",14,"#143847");who.VerticalAlignment=VerticalAlignment.Center;who.FontWeight=FontWeights.SemiBold;header.Children.Add(who);
        var at=Text(stamp,11,"#79909D");at.VerticalAlignment=VerticalAlignment.Center;at.Margin=new Thickness(10,0,0,0);header.Children.Add(at);
        box.Children.Add(header);
        if(content.Length!=0)box.Children.Add(Markdown(content));
      }else{
        var small=Text("",13,role=="error"?"#B23B3B":"#607887");
        small.LineHeight=21;
        if(role=="system"&&content.StartsWith("已将原件保存到被控端项目\n",StringComparison.Ordinal)){
          var details=new Expander{Header="✓  原件已保存到被控端    ·    "+(content.Split('\n').Length-1)+" 个文件",Foreground=ColorOf("#42756C"),FontSize=12,Content=small};
          small.Text=content.Substring(content.IndexOf('\n')+1);small.Margin=new Thickness(24,5,0,0);box.Children.Add(details);
        }else{
          EmojiText(small,(role=="progress"?"进展   ":"")+content);
          box.Children.Add(new Border{Child=small,BorderBrush=ColorOf("#C4D6D7"),BorderThickness=new Thickness(2,0,0,0),Padding=new Thickness(10,1,0,1)});
        }
        box.Margin=new Thickness(0,2,0,8);
      }
      if(!Outgoing&&!archived&&role=="system"&&!String.IsNullOrEmpty((string)msg.inputFolder)){
        string folder=msg.inputFolder;
        var showInput=new Button{Content="打开原件目录",HorizontalAlignment=HorizontalAlignment.Left,Margin=new Thickness(0,6,0,1)};
        showInput.Click+=async(s,e)=>await Run(async()=>{
          string directory=await api.Call("inputDirectory",new{id,archive=group,folder});
          OpenFolder(directory);
        });
        box.Children.Add(showInput);
      }
      foreach(dynamic file in msg.files){
        box.Children.Add(FileCard(id,group,(string)file.id,(string)file.name,Convert.ToDouble(file.size),(bool)file.local));
      }
      panel.Children.Add(box);
    }
    if(locked){
      var wait=Text(status=="running"?"●  Codex 正在回复…":status=="uploading"?"●  正在接收原件…":"●  等待被控端确认…",13,"#087568");
      wait.Margin=new Thickness(0,4,0,10);panel.Children.Add(wait);
      liveReply=new StackPanel();panel.Children.Add(liveReply);
      if(!String.IsNullOrEmpty(partialText))liveReply.Children.Add(Markdown(partialText));
    }
    if(follow)scroll.ScrollToEnd();else scroll.ScrollToVerticalOffset(previous);
  }
  async Task DownloadProject(){
    if(archived||!paired||!Outgoing)throw new Exception("请切换到当前连接的新会话。");
    if(downloading||sending||preparing||locked)throw new Exception("请等待当前任务或传输完成。");
    var save=new Microsoft.Win32.SaveFileDialog{Title="保存被控端共享项目",FileName="远程项目-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".zip",Filter="ZIP 压缩包|*.zip",DefaultExt=".zip",OverwritePrompt=false};
    if(save.ShowDialog(win)!=true)return;
    if(File.Exists(save.FileName))throw new Exception("该文件已存在，请选择新名称。");
    downloading=true;Show("Transfer",true);Show("Reveal",false);Btn("Pause").Content="取消";
    Label("FileProgress").Text="正在请求被控端批准…";Get<ProgressBar>("Bar").IsIndeterminate=true;
    Note("等待对方确认下载整个共享项目。");
    try{
      var result=await api.Call("projectZip",new{target=save.FileName});
      lastDir=Path.GetDirectoryName((string)result.path);Btn("Reveal").ToolTip="打开保存位置  ·  "+lastDir;Show("Reveal",true);
      Note("项目已保存  ·  "+result.count+" 个文件  ·  跳过 "+result.skipped+" 项  ·  "+result.path);
    }finally{downloading=false;Show("Transfer",false);Btn("Pause").Content="暂停";Get<ProgressBar>("Bar").IsIndeterminate=false;}
  }
  async Task Download(string id,string group,string file,string target=null,bool cached=false){
    if(downloading)throw new Exception("请等待当前下载完成。");
    downloading=true;Show("Transfer",!cached);Show("Reveal",false);Get<ProgressBar>("Bar").Value=0;
    Label("FileProgress").Text="正在准备下载…";
    try{
      string saved=null;
      if(!cached){
        var result=await api.Call("download",new{id,archive=group,file});
        saved=(string)result.path;
        if(Outgoing&&current==id&&group==archive){
          updated="download";pictures.Remove(file);
          await Run(()=>Read());
        }
      }
      if(target!=null){
        Show("Transfer",false);
        Note("正在保存原图…");
        var copy=await api.Call("saveImage",new{id,archive=group,file,target});
        saved=(string)copy.path;
      }
      lastDir=Path.GetDirectoryName(saved);
      Btn("Reveal").ToolTip="打开保存位置  ·  "+lastDir;Show("Reveal",true);
      Note(target!=null?"图片已保存  ·  "+saved:"已下载 "+Path.GetFileName(saved)+"，可从右上角打开下载目录。");
    }finally{downloading=false;Show("Transfer",false);}
  }
 }
}
