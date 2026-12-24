using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using D=System.Drawing;
using DI=System.Drawing.Imaging;

namespace Lan {
 internal partial class Shell {
  sealed class FrameData {
    public string jpeg{get;set;}
    public double seconds{get;set;}
  }
  sealed class MediaData {
    public string name{get;set;}
    public long size{get;set;}
    public string kind{get;set;}
    public string thumb{get;set;}
    public FrameData[] frames{get;set;}
  }
  sealed class Chosen {
    public string path;
    public MediaData item;
    public bool temporary;
  }
  readonly List<Chosen> chosen=new List<Chosen>();
  bool preparing;
  static readonly string[] Videos={".mp4",".mov",".m4v",".mkv",".webm",".avi"};
  static readonly string[] Pictures={".jpg",".jpeg",".png",".bmp",".gif"};
  static string Encode(D.Image im,int bound,int quality,int limit){
    var codec=DI.ImageCodecInfo.GetImageEncoders().First(c=>c.FormatID==DI.ImageFormat.Jpeg.Guid);
    while(bound>=64){
      double scale=Math.Min(1.0,(double)bound/Math.Max(im.Width,im.Height));
      using(var bmp=new D.Bitmap(Math.Max(1,(int)(scale*im.Width)),Math.Max(1,(int)(scale*im.Height))))
      using(var g=D.Graphics.FromImage(bmp))
      using(var ms=new MemoryStream())
      using(var param=new DI.EncoderParameters(1)){
        g.Clear(D.Color.White);g.InterpolationMode=D.Drawing2D.InterpolationMode.HighQualityBicubic;
        g.DrawImage(im,0,0,bmp.Width,bmp.Height);
        param.Param[0]=new DI.EncoderParameter(DI.Encoder.Quality,(long)quality);
        bmp.Save(ms,codec,param);
        if(ms.Length<=limit)return Convert.ToBase64String(ms.ToArray());
      }
      bound=(int)(bound*.73);
    }
    throw new Exception("图片过大，请改用尺寸更小的图片。");
  }
  static MediaData Picture(FileInfo file){
    using(var im=D.Image.FromFile(file.FullName)){
      if((long)im.Width*im.Height>64000000)throw new Exception("图片超过 6400 万像素。");
      if(im.PropertyIdList.Contains(274)){
        int code=im.GetPropertyItem(274).Value[0];
        if(code>=2&&code<=8)im.RotateFlip((D.RotateFlipType)new[]{0,0,4,2,6,5,1,7,3}[code]);
      }
      return new MediaData{name=file.Name,size=file.Length,kind="image",thumb=Encode(im,210,75,20000),
        frames=new[]{new FrameData{jpeg=Encode(im,1920,90,1120000),seconds=0}}};
    }
  }
  static BitmapImage Decode(string data,int width){
    var img=new BitmapImage();
    using(var stream=new MemoryStream(Convert.FromBase64String(data))){
      img.BeginInit();img.CacheOption=BitmapCacheOption.OnLoad;img.DecodePixelWidth=width;img.StreamSource=stream;img.EndInit();img.Freeze();
    }
    return img;
  }
  void InspectMedia(Chosen entry){
    var stack=new StackPanel{Margin=new Thickness(14)};
    foreach(var f in entry.item.frames){
      if(entry.item.kind=="video")stack.Children.Add(Text(f.seconds.ToString("0.##")+" s",14,"#536974"));
      stack.Children.Add(new Image{Source=Decode(f.jpeg,1280),Stretch=Stretch.Uniform,MaxHeight=620,Margin=new Thickness(0,5,0,14)});
    }
    var viewer=new Window{Owner=win,Title=entry.item.name,Width=Math.Min(810,win.ActualWidth*.9),Height=Math.Min(720,win.ActualHeight*.9),WindowStartupLocation=WindowStartupLocation.CenterOwner,
      Content=new ScrollViewer{Content=stack,VerticalScrollBarVisibility=ScrollBarVisibility.Auto}};
    viewer.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape)viewer.Close();};
    viewer.ShowDialog();
  }
  Border MediaTile(string name,string thumb,long size,bool video,int count,Chosen draft){
    var line=new DockPanel();
    if(draft!=null){
      var remove=new Button{Content="×",ToolTip="移除",Style=(Style)win.Resources["Quiet"],FontSize=16,Padding=new Thickness(5,1,5,1)};
      DockPanel.SetDock(remove,Dock.Right);line.Children.Add(remove);
      remove.Click+=(s,e)=>{if(preparing||sending)return;Discard(draft);RenderAttachments();};
    }
    var info=new StackPanel{VerticalAlignment=VerticalAlignment.Center,Width=draft==null?118:99};
    var title=Text(name,12,"#203943");title.TextWrapping=TextWrapping.NoWrap;title.TextTrimming=TextTrimming.CharacterEllipsis;title.FontWeight=FontWeights.SemiBold;
    info.Children.Add(title);
    var sub=Text((video?"视频 "+count+" 帧":"图片")+" · "+SizeOf(size),11,"#617C87");sub.Margin=new Thickness(0,3,0,0);
    info.Children.Add(sub);
    try{
      var cover=new Image{Source=Decode(thumb,144),Stretch=Stretch.UniformToFill,Width=47,Height=42,Margin=new Thickness(0,0,8,0)};
      if(draft!=null){cover.Cursor=Cursors.Hand;cover.MouseLeftButtonUp+=(s,e)=>InspectMedia(draft);cover.ToolTip="预览将发送的画面";}
      line.Children.Add(cover);
    }catch{}
    line.Children.Add(info);
    return new Border{Child=line,CornerRadius=new CornerRadius(9),Padding=new Thickness(6),
      Background=ColorOf("#F4F8F9"),BorderBrush=ColorOf("#DDE8EB"),BorderThickness=new Thickness(1),ToolTip=name,
      Margin=new Thickness(0,0,7,5),HorizontalAlignment=HorizontalAlignment.Left};
  }
  void RenderAttachments(){
    var panel=Get<StackPanel>("Attachments");panel.Children.Clear();
    foreach(var item in chosen){
      var m=item.item;
      panel.Children.Add(MediaTile(m.name,m.thumb,m.size,m.kind=="video",m.frames.Length,item));
    }
    bool any=chosen.Count>0;
    Show("MediaChoice",any);
    Show("Strip",any);Show("Originals",any);Show("Direct",!any);
    Label("ChatTitle").ToolTip="被控端 Codex · GPT-6.3 Astra · 极高";
    if(!any)Get<CheckBox>("Originals").IsChecked=false;
    UpdateMediaChoice();
    Label("Hint").Text=any?"想让 Codex 关注哪些细节？":"给被控端 Codex 发消息，也可粘贴图片或拖入视频…";
  }
  void UpdateMediaChoice(){
    bool images=chosen.Any(x=>x.item.kind=="image");
    Label("MediaHint").Text=IsChecked("Originals")?"原件保存在共享项目 LAN-Input，其他获准设备也可读取。":
      images?"抠图或重启后续聊需要保存原件。也可只发送预览。":"仅发送视频采样画面，不保留原视频。";
  }
  bool? ChooseStorage(bool writable){
    bool? save=null;
    var card=new StackPanel{Margin=new Thickness(24)};
    var dialog=new Window{Owner=win,Title="发送附件",Width=490,SizeToContent=SizeToContent.Height,
      WindowStartupLocation=WindowStartupLocation.CenterOwner,ResizeMode=ResizeMode.NoResize,
      FontFamily=win.FontFamily,Background=Brushes.White,Content=card,ShowInTaskbar=false};
    var title=Text(writable?"要将原件保存到被控端吗？":"被控端当前只读",19,"#182C3A");
    title.FontWeight=FontWeights.SemiBold;card.Children.Add(title);
    string subject=chosen.Any(x=>x.item.kind=="video")?"本次全部附件（含视频）":"图片原件";
    var detail=Text(writable?"抠图或重启后继续处理，请保存原件。"+subject+"和文件元数据将写入共享项目 LAN-Input，其他获准设备也可读取。":"只读项目不能保存原件或导出抠图。需要保存时，请先让被控端允许写入项目。",14,"#425A69");
    detail.Margin=new Thickness(0,14,0,8);card.Children.Add(detail);
    card.Children.Add(Text("仅发送预览时，同一会话可以临时追问，停止接收后预览缓存会清空。",13,"#607887"));
    var buttons=new WrapPanel{HorizontalAlignment=HorizontalAlignment.Right,Margin=new Thickness(0,22,0,0)};
    var cancel=new Button{Content="取消",IsCancel=true};
    var preview=new Button{Content="仅发送预览",Margin=new Thickness(8,0,0,0)};
    preview.Click+=(s,e)=>{save=false;dialog.Close();};
    buttons.Children.Add(cancel);buttons.Children.Add(preview);
    if(writable){
      var original=new Button{Content="保存原件并发送",Margin=new Thickness(8,0,0,0),Style=(Style)win.FindResource("Primary")};
      original.Click+=(s,e)=>{save=true;dialog.Close();};buttons.Children.Add(original);
    }
    foreach(Button button in buttons.Children){
      button.MinHeight=36;button.Padding=new Thickness(14,6,14,6);button.FontSize=14;
    }
    card.Children.Add(buttons);dialog.ShowDialog();return save;
  }
  void Discard(Chosen item){
    chosen.Remove(item);
    if(item.temporary)try{File.Delete(item.path);}catch{}
  }
  void ClearMedia(){foreach(var m in chosen.ToArray())Discard(m);RenderAttachments();}
  void ToggleInput(bool enabled){
    foreach(string key in new[]{"Draft","Chats","Kind","New","Outbox","Inbox","Attach","Send","Originals","Attachments","Search"})Enable(key,enabled);
  }
  async Task AddMedia(string[] paths,bool clipboard=false){
    if(preparing||sending||!Shown("Composer"))return;
    preparing=true;ToggleInput(false);
    try{
      foreach(string file in paths){
        if(chosen.Count>=4)throw new Exception("每条消息最多添加 4 个附件。");
        var f=new FileInfo(file);
        if(f.FullName.StartsWith(@"\\")||!f.Exists||f.Length==0||f.Name.Length>150||f.Name.StartsWith("."))throw new Exception("请使用本机的普通图片或视频文件。");
        string ext=f.Extension.ToLowerInvariant();
        MediaData m;
        if(Videos.Contains(ext)){
          Show("UploadPanel",true);Label("UploadInfo").Text="正在提取视频画面…";Get<ProgressBar>("UploadBar").IsIndeterminate=true;
          var result=await api.Call("video",new{file=f.FullName});
          var frames=((object[])result.frames).Select(x=>{dynamic a=x;return new FrameData{jpeg=a.jpeg,seconds=Convert.ToDouble(a.seconds)};}).ToArray();
          using(var ms=new MemoryStream(Convert.FromBase64String(frames[0].jpeg)))
          using(var im=D.Image.FromStream(ms))
            m=new MediaData{kind="video",name=f.Name,size=f.Length,frames=frames,thumb=Encode(im,210,75,20000)};
        }else if(Pictures.Contains(ext)){
          if(f.Length>64*1024*1024)throw new Exception("单张图片不能超过 64 MiB。");
          m=await Task.Run(()=>Picture(f));
        }else throw new Exception("支持 JPG、PNG、BMP、GIF、MP4、MOV、M4V、MKV、WebM 和 AVI。");
        if(chosen.Sum(x=>x.item.frames.Length)+m.frames.Length>16||chosen.SelectMany(x=>x.item.frames).Sum(x=>x.jpeg.Length)+m.frames.Sum(x=>x.jpeg.Length)>6400000)
          throw new Exception("分析画面过多，请分次发送。");
        if(closing)return;
        chosen.Add(new Chosen{path=f.FullName,item=m,temporary=clipboard});
        RenderAttachments();
        Note("点击缩略图预览发送内容。图片和动图取静态画面，视频按时间采样，不含声音。");
      }
    }finally{
      FinishPreparing();
      if(clipboard&&!chosen.Any(x=>x.path==paths[0]))try{File.Delete(paths[0]);}catch{}
    }
  }
  void FinishPreparing(){
    preparing=false;Show("UploadPanel",false);ToggleInput(true);UpdateComposer();Field("Draft").Focus();
  }
  async Task PasteImage(){
    if(chosen.Count>=4)throw new Exception("每条消息最多添加 4 个附件。");
    var img=Clipboard.GetImage();if(img==null)return;
    string name=Path.Combine(Path.GetTempPath(),"粘贴图片-"+Guid.NewGuid().ToString("N")+".png");
    var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(img));
    using(var stream=new FileStream(name,FileMode.CreateNew,FileAccess.Write))png.Save(stream);
    await AddMedia(new[]{name},true);
  }
  void SetupMedia(){
    Get<CheckBox>("Originals").Checked+=(s,e)=>UpdateMediaChoice();
    Get<CheckBox>("Originals").Unchecked+=(s,e)=>UpdateMediaChoice();
    Action("Attach",async()=>{
      var d=new Microsoft.Win32.OpenFileDialog{Multiselect=true,Title="选择图片或视频",Filter="图片和视频|*.jpg;*.jpeg;*.png;*.gif;*.bmp;*.mp4;*.mov;*.m4v;*.mkv;*.webm;*.avi|图片|*.jpg;*.jpeg;*.png;*.gif;*.bmp|视频|*.mp4;*.mov;*.m4v;*.mkv;*.webm;*.avi"};
      if(d.ShowDialog(win)==true)await AddMedia(d.FileNames);
    });
    Action("AbortSend",async()=>{await api.Call("abortSend");});
    Field("Draft").TextChanged+=(s,e)=>Show("Hint",Field("Draft").Text.Length==0);
    Field("Draft").PreviewKeyDown+=async(s,e)=>{
      if(e.Key!=Key.V||Keyboard.Modifiers!=ModifierKeys.Control||preparing||sending)return;
      if(Clipboard.ContainsFileDropList()){e.Handled=true;await Run(()=>AddMedia(Clipboard.GetFileDropList().Cast<string>().ToArray()));}
      else if(Clipboard.ContainsImage()){e.Handled=true;await Run(PasteImage);}
    };
    var area=Get<DockPanel>("Conversation");
    area.PreviewDragOver+=(s,e)=>{
      if(!e.Data.GetDataPresent(DataFormats.FileDrop))return;
      e.Effects=Shown("Composer")&&!sending&&!preparing?DragDropEffects.Copy:DragDropEffects.None;
      e.Handled=true;
    };
    area.PreviewDrop+=async(s,e)=>{
      if(!e.Data.GetDataPresent(DataFormats.FileDrop))return;
      e.Handled=true;
      var files=e.Data.GetData(DataFormats.FileDrop) as string[];
      if(files!=null)await Run(()=>AddMedia(files));
    };
    win.Closed+=(s,e)=>{foreach(var m in chosen.ToArray())Discard(m);};
  }
 }
}
