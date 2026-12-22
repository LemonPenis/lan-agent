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
  bool Outgoing{get{return Get<ComboBox>("Kind").SelectedIndex==0;}}
  string Kind{get{return Outgoing?"mirror":"inbox";}}
  static string Status(string s){
    switch(s){
      case "completed":return "已完成"; case "running":return "执行中"; case "confirming":return "等待确认";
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
  void SetupChat(){
    Get<ComboBox>("Kind").SelectionChanged+=async(s,e)=>{
      if(!ready)return;ClearChat();await Run(()=>Refresh(Outgoing&&paired));
    };
    Get<ListBox>("Chats").SelectionChanged+=async(s,e)=>{
      var entry=Get<ListBox>("Chats").SelectedItem as ListBoxItem;
      if(filling||entry==null)return;
      dynamic row=entry.Tag;
      string id=row.id,folder=row.archive;
      if(current!=id||folder!=archive)Field("Draft").Clear();
      current=id;archive=folder;updated="";
      await Run(Read);
    };
    Btn("New").Click+=async(s,e)=>{
      if(!paired){Get<RadioButton>("NavPair").IsChecked=true;return;}
      ClearChat();await Run(()=>Refresh(false));Field("Draft").Focus();
    };
    Action("Sync",async()=>{
      bool online=Outgoing&&paired;
      if(!online)Note("已重新读取本机记录。");
      await Refresh(online,true);
    });
    Action("OpenRecords",async()=>{
      OpenFolder((string)await api.Call("recordsFolder",new{kind=Kind}));
    });
    Action("CancelRemote",async()=>{
      await api.Call("cancelRemote",new{id=current,archive});
      Note("已向执行端请求停止。");await Refresh(true);
    });
    Action("Send",Send);
    Action("Pause",async()=>{await api.Call("cancelDownloads");});
    Btn("Reveal").Click+=(s,e)=>OpenFolder(lastDir);
    Field("Draft").PreviewKeyDown+=async(s,e)=>{
      if(e.Key==Key.Enter&&Keyboard.Modifiers==ModifierKeys.Control&&Btn("Send").IsEnabled&&!sending){
        e.Handled=true;await Run(Send,"Send");
      }
    };
    poll.Tick+=async(s,e)=>{
      if(closing||refreshing||sending)return;
      bool auto=IsChecked("Auto")&&paired;
      bool follow=page=="Chat"&&Outgoing&&paired&&locked&&!archived&&Shown("CancelRemote");
      try{
        if(auto||follow||page=="Chat")await Refresh(auto||follow);
      }catch(Exception err){Note(err.Message,true);}
    };
    ClearChat();
  }
  void UpdateComposer(){
    Show("Composer",Outgoing&&paired&&!archived&&!locked);
    Show("New",Outgoing);
    Enable("Auto",paired);
    if(!paired)Btn("New").Content="去连接电脑";else Btn("New").Content="＋ 新会话";
  }
  void ClearChat(){
    current=archive=updated=signature="";
    archived=locked=false;
    Get<ListBox>("Chats").Items.Clear();Show("NoChats",true);
    Show("CancelRemote",false);
    Field("Draft").Clear();
    Label("ChatTitle").Text=Outgoing&&paired?"新会话":"会话详情";
    var view=Get<StackPanel>("Messages");view.Children.Clear();
    view.Children.Add(Text(!Outgoing?"选择一条接收记录，查看本机执行过的任务。":
      paired?"在下方直接向另一台电脑发送消息，或从左侧继续已有会话。":"请先连接另一台电脑。已有的记录仍可从左侧查看。",14,"#637889"));
    UpdateComposer();
  }
  async Task Send(){
    if(sending)return;
    string prompt=Field("Draft").Text;
    if(String.IsNullOrWhiteSpace(prompt))throw new Exception("请输入要发送的内容。");
    sending=true;Enable("Draft",false);Enable("Chats",false);Enable("Kind",false);Enable("New",false);
    try{
      var result=await api.Call("ask",new{id=current,archive,prompt});
      current=result.id;archive="";updated="";signature="";
      Field("Draft").Clear();
      Note("已发送，正在同步执行端回复。");
    }finally{
      sending=false;Enable("Draft",true);Enable("Chats",true);Enable("Kind",true);Enable("New",true);
    }
    await Refresh(false);
  }
  async Task Refresh(bool online,bool showResult=false){
    if(refreshing)return;
    refreshing=true;
    try{
      if(online)try{await api.Call("sync");if(showResult)Note("本机副本已更新。");}catch(Exception e){Note("当前显示离线记录。"+e.Message,true);if(page!="Chat")return;online=false;}
      if(page!="Chat")return;
      string kind=Kind;
      var rows=(object[])await api.Call("list",new{kind});
      if(kind!=Kind)return;
      string next=String.Join("|",rows.Select(x=>{dynamic r=x;return (string)(r.id+r.archive+r.updated+r.status);}));
      if(signature!=next||archive==""&&current!=""){
        filling=true;
        try{
          var list=Get<ListBox>("Chats");list.Items.Clear();
          foreach(dynamic row in rows){
            var panel=new StackPanel{Margin=new Thickness(7,6,7,6)};
            var title=Text(((string)row.title).Replace("\n"," ").Trim(),13,"#263E52");
            title.TextWrapping=TextWrapping.NoWrap;title.TextTrimming=TextTrimming.CharacterEllipsis;title.Width=169;
            panel.Children.Add(title);
            var info=Text(((bool)row.current?"":"历史 · ")+Status((string)row.status)+"  "+DateTime.Parse((string)row.updated).ToLocalTime().ToString("MM/dd HH:mm"),11,"#667D8E");
            info.Margin=new Thickness(0,4,0,0);panel.Children.Add(info);
            var item=new ListBoxItem{Content=panel,Tag=row};
            list.Items.Add(item);
            if((string)row.id==current&&(archive==(string)row.archive||archive=="")){
              list.SelectedItem=item;archive=row.archive;
            }
          }
          Show("NoChats",rows.Length==0);signature=next;
        }finally{filling=false;}
      }
      if(current!=""&&archive!="")await Read();
    }finally{refreshing=false;}
  }
  async Task Read(){
    string id=current,group=archive,kind=Kind;
    var answer=await api.Call("read",new{id,archive=group,kind});
    if(id!=current||group!=archive||kind!=Kind||updated==(string)answer.updated)return;
    DrawMessages(answer,id,group);
  }
  void DrawMessages(dynamic answer,string id,string group){
    updated=answer.updated;
    archived=!(bool)answer.current||(string)answer.status=="native";
    locked=(string)answer.status=="running"||(string)answer.status=="confirming";
    Show("CancelRemote",Outgoing&&!archived&&locked&&paired);UpdateComposer();
    Label("ChatTitle").Text=(archived?"历史记录 · ":"")+Status((string)answer.status);
    var panel=Get<StackPanel>("Messages");panel.Children.Clear();
    foreach(dynamic msg in answer.messages){
      string role=msg.role;
      bool user=role=="user";
      string name=user?(Outgoing?"我":"对端用户"):role=="agent"?(Outgoing?"对端 Codex":"本机 Codex"):role=="progress"?"进展":"状态";
      var who=Text(name+"    "+DateTime.Parse((string)msg.at).ToLocalTime().ToString("HH:mm"),12,"#537187");
      who.Margin=new Thickness(0,8,0,4);panel.Children.Add(who);
      string content=System.Text.RegularExpressions.Regex.Replace((string)msg.text,@"(?m)^LAN_FILE: lanagent://[^\r\n]+","").Trim();
      foreach(dynamic f in msg.files)content=content.Replace("lanagent://"+id+"/"+f.id,(string)f.name);
      if(content.Length>0){
        var box=new TextBox{IsReadOnly=true,Text=content,BorderThickness=new Thickness(0),TextWrapping=TextWrapping.Wrap,
          Padding=new Thickness(12,9,12,9),FontSize=role=="progress"?13:14,Background=ColorOf(user?"#E6F5F0":"#F4F7FA")};
        panel.Children.Add(box);
      }
      foreach(dynamic file in msg.files){
        string fileId=file.id;
        var fileButton=new Button{Content=(Outgoing&&!archived?"下载  ":"文件  ")+file.name+"   ·   "+SizeOf(Convert.ToDouble(file.size)),
          HorizontalAlignment=HorizontalAlignment.Left,Margin=new Thickness(0,5,0,3),IsEnabled=Outgoing&&!archived&&paired};
        fileButton.Click+=async(s,e)=>await Run(()=>Download(id,group,fileId));
        panel.Children.Add(fileButton);
      }
    }
    Get<ScrollViewer>("Timeline").ScrollToEnd();
  }
  async Task Download(string id,string group,string file){
    if(downloading)throw new Exception("请等待当前下载完成。");
    downloading=true;Show("Transfer",true);Show("Reveal",false);Get<ProgressBar>("Bar").Value=0;
    Label("FileProgress").Text="正在准备下载…";
    try{
      var result=await api.Call("download",new{id,archive=group,file});
      lastDir=Path.GetDirectoryName((string)result.path);Show("Reveal",true);
      Note("下载已完成 · "+result.path);
    }finally{downloading=false;Show("Transfer",false);}
  }
 }
}
