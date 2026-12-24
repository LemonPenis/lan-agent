using System;
using System.Linq;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Controls.Primitives;
using System.Windows.Media;

namespace Lan {
 internal partial class Shell {
  string chatKind="mirror",filter="",selectedDevice="";
  bool autoSync,readingChat;
  int viewEpoch;
  class Recent {
    public string Kind,Id,Folder,Title,Status,Source,Updated;
    public bool Current,Draft;
    public Recent(string kind,dynamic r){
      Kind=kind;Id=r.id;Folder=r.archive;Title=r.title;Status=r.status;Source=r.source;Updated=r.updated;Current=r.current;
    }
    public string Key {get{return Kind+"|"+Folder+"|"+Id;}}
  }
  class DraftState {
    public string Text;
    public Chosen[] Media;
    public bool Images,Videos;
  }
  readonly Dictionary<string,DraftState> drafts=new Dictionary<string,DraftState>();
  string DraftKey {get{return peerId+"|"+archive+"|"+current;}}
  string FollowId(){
    if(Outgoing&&locked&&!archived&&!readingChat&&current!="")return current;
    foreach(ListBoxItem item in Get<ListBox>("Chats").Items){
      var row=item.Tag as Recent;
      if(row!=null&&row.Kind=="mirror"&&row.Current&&
        (row.Status=="running"||row.Status=="confirming"||row.Status=="uploading"))return row.Id;
    }
    return "";
  }
  void StashDraft(){
    if(!Outgoing||archived||readingChat||!paired||sending||preparing)return;
    if(Field("Draft").Text.Length==0&&chosen.Count==0)return;
    drafts[DraftKey]=new DraftState{Text=Field("Draft").Text,Media=chosen.ToArray(),Images=IsChecked("Originals"),Videos=IsChecked("VideoOriginals")};
    MarkDraft(true);
    chosen.Clear();Field("Draft").Clear();RenderAttachments();
  }
  void MarkDraft(bool present){
    foreach(ListBoxItem item in Get<ListBox>("Chats").Items){
      var row=item.Tag as Recent;
      if(row==null||row.Kind!="mirror"||row.Id!=current||row.Folder!=archive)continue;
      row.Draft=present;item.Content=HistoryCell(row);break;
    }
  }
  void RestoreDraft(){
    DraftState d;
    if(!Outgoing||!paired||archived||!drafts.TryGetValue(DraftKey,out d))return;
    drafts.Remove(DraftKey);
    MarkDraft(false);
    Field("Draft").Text=d.Text;Field("Draft").CaretIndex=d.Text.Length;
    chosen.AddRange(d.Media);
    Get<CheckBox>("Originals").IsChecked=d.Images;Get<CheckBox>("VideoOriginals").IsChecked=d.Videos;
    RenderAttachments();UpdateComposer();
  }
  void DropDrafts(){
    foreach(var draft in drafts.Values)foreach(var file in draft.Media)Discard(file);
    drafts.Clear();
  }
  void GoPage(string name){Get<RadioButton>("Nav"+name).IsChecked=true;}
  MenuItem Option(ContextMenu menu,string label,Action action,bool? check=null){
    var item=new MenuItem{Header=label,Padding=new Thickness(10,6,16,6),IsCheckable=check.HasValue,IsChecked=check??false};
    item.Click+=(s,e)=>action();menu.Items.Add(item);return item;
  }
  ContextMenu Popup(string button){
    return new ContextMenu{PlacementTarget=Btn(button),Placement=PlacementMode.Bottom,FontSize=14,
      FontFamily=win.FontFamily,MinWidth=164,Padding=new Thickness(5),Background=Brushes.White,BorderBrush=ColorOf("#DFE7E8")};
  }
  void SetFilter(string value){
    filter=value;Label("FilterText").Text=filter=="mirror"?"发出":filter=="inbox"?"收到":"全部";
    FilterRows();
  }
  void SetupHistory(){
    Btn("EmojiPicker").Click+=(s,e)=>OpenEmoji();
    Btn("ChatSettings").Click+=(s,e)=>GoPage("Guide");
    Btn("ChatPair").Click+=(s,e)=>GoPage("Pair");
    Btn("ChatHost").Click+=(s,e)=>GoPage("Host");
    Btn("ChatTools").Click+=(s,e)=>{
      var menu=Popup("ChatTools");
      Option(menu,"快速开始",()=>GoPage("Guide"));
      Option(menu,"插件管理",()=>GoPage("Plugin"));
      Option(menu,"导出日志",async()=>await Run(ExportLog));
      Option(menu,"一键更新",async()=>await Run(()=>GetRelease(true)));
      menu.IsOpen=true;
    };
    Btn("ChatMore").Click+=(s,e)=>{
      var menu=Popup("ChatMore");
      Option(menu,"自动同步全部会话",()=>autoSync=!autoSync,autoSync).IsEnabled=paired&&!peerPaused&&!pairing;
      Option(menu,"打开发出记录目录",async()=>await Run(()=>Records("mirror")));
      Option(menu,"打开接收记录目录",async()=>await Run(()=>Records("inbox")));
      Option(menu,"新会话    Ctrl + N",async()=>await Run(NewChat)).IsEnabled=!preparing&&!sending;
      menu.IsOpen=true;
    };
    Btn("ChatFilter").Click+=(s,e)=>{
      var menu=Popup("ChatFilter");
      Option(menu,"全部会话",()=>SetFilter(""),filter=="");
      Option(menu,"只看发出",()=>SetFilter("mirror"),filter=="mirror");
      Option(menu,"只看收到",()=>SetFilter("inbox"),filter=="inbox");
      menu.IsOpen=true;
    };
    Btn("ToggleHistory").Click+=(s,e)=>Show("HistoryPanel",!Shown("HistoryPanel"));
    Btn("Jump").Click+=(s,e)=>Get<ScrollViewer>("Timeline").ScrollToEnd();
    Get<ScrollViewer>("Timeline").ScrollChanged+=(s,e)=>{
      var v=(ScrollViewer)s;Show("Jump",v.ScrollableHeight-v.VerticalOffset>160);
    };
    Field("Search").TextChanged+=(s,e)=>FilterRows();
    var list=Get<ListBox>("Chats");
    list.SelectionChanged+=async(s,e)=>{
      var item=list.SelectedItem as ListBoxItem;
      if(filling||item==null||!ready)return;
      var row=item.Tag as Recent;if(row==null)return;
      await Run(()=>SelectChat(row));
    };
    Action("New",NewChat);
    win.PreviewKeyDown+=async(s,e)=>{
      if(page!="Chat"||!ready||closing||updating||preparing||sending||Shown("Confirm")||Keyboard.Modifiers!=ModifierKeys.Control)return;
      if(e.Key==Key.N){e.Handled=true;await Run(NewChat);}
      else if(e.Key==Key.K){e.Handled=true;Show("HistoryPanel",true);Field("Search").Focus();Field("Search").SelectAll();}
    };
  }
  void InsertEmoji(string value){
    var box=Field("Draft");
    int cursor=box.SelectionStart;
    if(box.Text.Length-box.SelectionLength+value.Length>box.MaxLength){Note("消息太长，请删减后再试。",true);return;}
    box.SelectedText=value;box.CaretIndex=cursor+value.Length;box.Focus();
  }
  void OpenEmoji(){
    if(preparing||sending||!Shown("Composer"))return;
    var grid=new UniformGrid{Columns=6};
    var panel=new StackPanel();
    var popup=new Popup{PlacementTarget=Btn("EmojiPicker"),Placement=PlacementMode.Top,StaysOpen=false,AllowsTransparency=true,
      Child=new Border{Background=Brushes.White,BorderBrush=ColorOf("#D6E1E6"),BorderThickness=new Thickness(1),CornerRadius=new CornerRadius(14),
        Padding=new Thickness(12,10,12,8),Margin=new Thickness(0,0,0,6),Child=panel}};
    var header=Text("常用表情",13,"#3C5965");header.Margin=new Thickness(5,0,0,6);
    panel.Children.Add(header);panel.Children.Add(grid);
    foreach(string s in "😀 😊 😄 😂 😍 🥳 👍 🙌 👏 🙏 🤔 😎 ✅ ❌ 🔍 💡 ✨ 🎯 ❤️ 🔥 🚀 🖼️ 🎨 🎬".Split(' ')){
      string glyph=s;
      var face=Text("",21,"#244644");EmojiText(face,glyph);
      var pick=new Button{Width=38,Height=36,Content=face,Style=(Style)win.Resources["Quiet"],Padding=new Thickness(1),ToolTip=glyph};
      pick.Click+=(sender,args)=>{popup.IsOpen=false;InsertEmoji(glyph);};
      grid.Children.Add(pick);
    }
    var more=Text("Win + .   打开系统表情面板",12,"#748795");more.Margin=new Thickness(5,8,0,1);panel.Children.Add(more);
    popup.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){popup.IsOpen=false;e.Handled=true;Field("Draft").Focus();}};
    popup.IsOpen=true;((Button)grid.Children[0]).Focus();
  }
  async Task Records(string kind){OpenFolder((string)await api.Call("recordsFolder",new{kind}));}
  async Task NewChat(){
    if(!paired){GoPage("Pair");return;}
    if(sending||preparing)return;
    StashDraft();chatKind="mirror";Field("Search").Clear();SetFilter("");
    ClearChat();RestoreDraft();await Refresh(false);Field("Draft").Focus();
  }
  async Task SelectChat(Recent row){
    if(sending||preparing)return;
    if(Kind==row.Kind&&current==row.Id&&archive==row.Folder&&!readingChat&&updated!="")return;
    StashDraft();Field("Draft").Clear();ClearMedia();ClearPictures();
    chatKind=row.Kind;selectedTitle=row.Title;selectedDevice=row.Source;
    current=row.Id;archive=row.Folder;updated=partialText="";
    int epoch=++viewEpoch;
    readingChat=true;archived=true;locked=false;
    Show("CancelRemote",false);UpdateComposer();SetChatTitle(selectedTitle);
    Label("ChatState").Text="正在打开…";
    Get<StackPanel>("Messages").Children.Clear();
    try{
      await Read();
      if(epoch!=viewEpoch)return;
      readingChat=false;UpdateComposer();RestoreDraft();
      // An open task is followed by the one-second poll. Completed local history
      // should open immediately even if the peer is asleep.
      if(Outgoing&&row.Current&&!locked&&!peerPaused&&!pairing&&paired&&!peerLost&&!refreshing)
        await Refresh(true,false,row.Id);
    }finally{
      if(epoch==viewEpoch){readingChat=false;UpdateComposer();}
    }
  }
  void FilterRows(){
    string q=Field("Search").Text.Trim();int count=0;
    foreach(ListBoxItem item in Get<ListBox>("Chats").Items){
      var row=item.Tag as Recent;if(row==null)continue;
      bool visible=(filter==""||filter==row.Kind)&&(row.Title+" "+DeviceName(row)).IndexOf(q,StringComparison.OrdinalIgnoreCase)>=0;
      item.Visibility=visible?Visibility.Visible:Visibility.Collapsed;if(visible)count++;
    }
    Label("NoChats").Text=q==""?"暂无会话":"没有匹配的会话";
    Show("NoChats",count==0);
  }
  string DeviceName(Recent row){
    if(!String.IsNullOrEmpty(row.Source))return row.Source;
    return row.Kind=="inbox"?"本机接收":row.Current&&paired?Label("Peer").Text:"已发出";
  }
  static string When(string value){
    DateTime time=DateTime.Parse(value).ToLocalTime();
    return time.ToString(time.Date==DateTime.Today?"HH:mm":time.Year==DateTime.Today.Year?"MM/dd":"yy/MM/dd");
  }
  void DisplayRows(object[] sent,object[] received){
    var rows=sent.Select(r=>new Recent("mirror",r)).Concat(received.Select(r=>new Recent("inbox",r)))
      .OrderByDescending(r=>r.Updated,StringComparer.Ordinal).ToArray();
    string next=String.Join("\n",rows.Select(r=>r.Key+"|"+r.Updated+"|"+r.Status+"|"+DeviceName(r)+"|"+r.Current+"|"+r.Title));
    if(signature==next&&!(archive==""&&current!=""))return;
    filling=true;
    try{
      var list=Get<ListBox>("Chats");
      var keep=list.SelectedItem as ListBoxItem;
      var items=list.Items.Cast<ListBoxItem>().Where(x=>x.Tag is Recent).ToDictionary(x=>((Recent)x.Tag).Key);
      int index=0;
      foreach(var row in rows){
        row.Draft=row.Kind=="mirror"&&drafts.ContainsKey(peerId+"|"+row.Folder+"|"+row.Id);
        ListBoxItem item;
        if(!items.TryGetValue(row.Key,out item))item=new ListBoxItem();
        var last=item.Tag as Recent;
        if(last==null||last.Draft!=row.Draft||last.Updated!=row.Updated||last.Status!=row.Status||last.Source!=row.Source||last.Current!=row.Current||last.Title!=row.Title||(string)item.ToolTip!=row.Title+"\n"+DeviceName(row)){
          item.Content=HistoryCell(row);item.Tag=row;item.ToolTip=row.Title+"\n"+DeviceName(row);
        }
        if(index>=list.Items.Count||list.Items[index]!=item){
          if(last!=null)list.Items.Remove(item);
          list.Items.Insert(index,item);
        }
        if(row.Kind==Kind&&row.Id==current&&(row.Folder==archive||archive==""&&row.Current)){
          list.SelectedItem=item;archive=row.Folder;selectedTitle=row.Title;selectedDevice=row.Source;
        }
        index++;
      }
      while(list.Items.Count>index)list.Items.RemoveAt(index);
      if(keep==null&&list.SelectedItem!=null)list.ScrollIntoView(list.SelectedItem);
      signature=next;FilterRows();
    }finally{filling=false;}
  }
  StackPanel HistoryCell(Recent row){
    var panel=new StackPanel();
    var title=Text(row.Title.Replace("\n"," ").Trim(),14,"#233944");
    title.TextWrapping=TextWrapping.NoWrap;title.TextTrimming=TextTrimming.CharacterEllipsis;title.FontWeight=FontWeights.Medium;
    EmojiText(title,title.Text);
    panel.Children.Add(title);
    var info=new DockPanel{Margin=new Thickness(0,5,0,0)};
    var date=Text(When(row.Updated),11,"#768994");DockPanel.SetDock(date,Dock.Right);info.Children.Add(date);
    bool sent=row.Kind=="mirror";
    var arrow=Text(sent?"↗":"↙",13,sent?"#137B6A":"#6176A3");arrow.Margin=new Thickness(0,0,5,0);
    arrow.ToolTip=sent?"发给被控端":"本机接收";info.Children.Add(arrow);
    var state=Text(row.Draft?"草稿  ·  ":!row.Current?"历史  ·  ":row.Status=="completed"?"":Status(row.Status)+"  ·  ",11,row.Draft?"#B05923":"#627A88");
    if(!String.IsNullOrEmpty(state.Text))info.Children.Add(state);
    var device=Text(DeviceName(row),11,"#627A88");device.Margin=new Thickness(0,0,4,0);
    device.TextWrapping=TextWrapping.NoWrap;device.TextTrimming=TextTrimming.CharacterEllipsis;
    info.Children.Add(device);panel.Children.Add(info);
    return panel;
  }
 }
}
