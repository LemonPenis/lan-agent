using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Input;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Lan {
 internal partial class Shell {
  sealed class Tile {
    public string File,Id,Kind,Group,Name;
    public Button Button;
    public bool Pending,Done,Local;
    public int Epoch;
  }
  // Fetch only visible and adjacent published previews. Never follow a Markdown
  // URL, a file name, or a path supplied by an assistant.
  readonly List<Tile> tiles=new List<Tile>();
  readonly Dictionary<string,BitmapSource> pictures=new Dictionary<string,BitmapSource>();
  int galleryEpoch,loading;
  static Brush GridBrush(){
    var g=new DrawingGroup();
    using(var dc=g.Open()){
      var shade=ColorOf("#EBEEF1");dc.DrawRectangle(Brushes.White,null,new Rect(0,0,20,20));
      dc.DrawRectangle(shade,null,new Rect(0,0,10,10));dc.DrawRectangle(shade,null,new Rect(10,10,10,10));
    }
    var b=new DrawingBrush(g){TileMode=TileMode.Tile,Viewport=new Rect(0,0,20,20),ViewportUnits=BrushMappingMode.Absolute};
    b.Freeze();return b;
  }
  void SetupGallery(){
    var view=Get<ScrollViewer>("Timeline");
    view.ScrollChanged+=(s,e)=>CheckGallery();
    view.IsVisibleChanged+=(s,e)=>CheckGallery();
  }
  void ClearPictures(){StartGallery();pictures.Clear();}
  void StartGallery(){galleryEpoch++;tiles.Clear();}
  void CheckGallery(){
    if(closing||page!="Chat"||loading>=2||!ready||tiles.Count==0)return;
    var view=Get<ScrollViewer>("Timeline");
    foreach(var tile in tiles.ToArray()){
      if(loading>=2)break;
      if(tile.Done||tile.Pending||!tile.Button.IsVisible||!tile.Button.IsLoaded||tile.Epoch!=galleryEpoch)continue;
      if(!tile.Local&&tile.Kind=="mirror"&&(peerPaused||pairing||!paired))continue;
      if(!view.IsAncestorOf(tile.Button))continue;
      double y=tile.Button.TranslatePoint(new Point(),view).Y;
      if(y+tile.Button.ActualHeight< -200||y>view.ActualHeight+200)continue;
      LoadTile(tile);
    }
  }
  async void LoadTile(Tile tile){
    if(tile.Pending||tile.Epoch!=galleryEpoch||closing||loading>=2)return;
    tile.Pending=true;loading++;
    tile.Button.Content="正在加载预览…";
    try{
      var data=await api.Call("previewImage",new{kind=tile.Kind,id=tile.Id,archive=tile.Group,file=tile.File,local=tile.Local});
      if(closing||tile.Epoch!=galleryEpoch||tile.Kind!=Kind||tile.Id!=current||tile.Group!=archive||!tile.Local&&tile.Kind=="mirror"&&peerPaused)return;
      string png=data.png;
      var bitmap=await Task.Run(()=>Decode(png,0));
      if(closing||tile.Epoch!=galleryEpoch||!tile.Local&&tile.Kind=="mirror"&&peerPaused)return;
      if(pictures.Count>=12)pictures.Remove(pictures.Keys.First());
      pictures[tile.File]=bitmap;
      FillTile(tile,bitmap);
    }catch{
      if(!closing&&tile.Epoch==galleryEpoch){
        tile.Button.Content="预览暂不可用  ·  点击重试";
        tile.Button.ToolTip="请确认两端已更新，文件仍在原项目内。";
        tile.Button.Height=48;tile.Done=true;
      }
    }finally{
      tile.Pending=false;loading--;
      if(!closing)QueueGallery();
    }
  }
  void QueueGallery(){win.Dispatcher.BeginInvoke(new Action(CheckGallery));}
  void FillTile(Tile tile,BitmapSource bitmap){
    var viewport=Get<ScrollViewer>("Timeline");
    bool follow=viewport.ScrollableHeight-viewport.VerticalOffset<60;
    tile.Done=true;
    var button=tile.Button;
    button.ToolTip="放大查看  ·  "+tile.Name;
    button.Height=Double.NaN;
    button.MaxWidth=Math.Max(150,Math.Min(425,bitmap.PixelWidth*1.25));
    button.Content=new Border{CornerRadius=new CornerRadius(8),Background=GridBrush(),
      Child=new Image{Source=bitmap,MaxHeight=320,Stretch=Stretch.Uniform,StretchDirection=StretchDirection.Both}};
    if(follow&&button.IsLoaded)viewport.ScrollToEnd();
  }
  void Enlarge(string title,BitmapSource bmp){
    var panel=new DockPanel{Margin=new Thickness(18)};
    var viewer=new Window{Title=title+"  ·  预览",Owner=win,Width=Math.Min(910,win.ActualWidth*.94),Height=Math.Min(805,win.ActualHeight*.94),
      WindowStartupLocation=WindowStartupLocation.CenterOwner,Content=panel,Background=ColorOf("#F4F6F7"),FontFamily=win.FontFamily};
    var tools=new DockPanel{Margin=new Thickness(0,0,0,13)};
    DockPanel.SetDock(tools,Dock.Top);panel.Children.Add(tools);
    var image=new Image{Source=bmp,Stretch=Stretch.Uniform};
    var canvas=new Border{Child=image,Background=GridBrush(),CornerRadius=new CornerRadius(8),HorizontalAlignment=HorizontalAlignment.Center,VerticalAlignment=VerticalAlignment.Center};
    var scroller=new ScrollViewer{Content=canvas,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,HorizontalScrollBarVisibility=ScrollBarVisibility.Auto};
    panel.Children.Add(scroller);
    int background=0;
    var brushes=new[]{GridBrush(),ColorOf("#1D2734"),Brushes.White};
    var bg=new Button{Content="切换底色",Padding=new Thickness(12,5,12,5),Style=(Style)win.FindResource(typeof(Button))};
    bg.Click+=(s,e)=>canvas.Background=brushes[++background%3];DockPanel.SetDock(bg,Dock.Right);tools.Children.Add(bg);
    var scale=new Slider{Minimum=.35,Maximum=3,Value=1,Width=135,VerticalAlignment=VerticalAlignment.Center,Margin=new Thickness(12,0,18,0),ToolTip="缩放预览"};
    DockPanel.SetDock(scale,Dock.Right);tools.Children.Add(scale);
    var label=Text(title,14,"#223744");label.TextTrimming=TextTrimming.CharacterEllipsis;label.TextWrapping=TextWrapping.NoWrap;
    label.VerticalAlignment=VerticalAlignment.Center;tools.Children.Add(label);
    Action resize=()=>{
      double fit=Math.Max(.01,Math.Min((scroller.ActualWidth-24)/bmp.PixelWidth,(scroller.ActualHeight-24)/bmp.PixelHeight));
      image.Width=fit*bmp.PixelWidth*scale.Value;image.Height=fit*bmp.PixelHeight*scale.Value;
    };
    scroller.SizeChanged+=(s,e)=>resize();scale.ValueChanged+=(s,e)=>resize();
    viewer.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape)viewer.Close();};
    viewer.ShowDialog();
  }
  FrameworkElement FileCard(string id,string group,string file,string name,double size,bool local){
    bool download=Outgoing&&!archived&&paired;
    bool preview=(local||!archived)&&size<=64*1024*1024&&Pictures.Any(ext=>name.EndsWith(ext,StringComparison.OrdinalIgnoreCase));
    var card=new StackPanel{MaxWidth=430,HorizontalAlignment=HorizontalAlignment.Left,Margin=new Thickness(0,6,0,4)};
    if(preview){
      var button=new Button{Padding=new Thickness(0),Content="正在加载预览…",MinWidth=186,Height=145,
        Foreground=ColorOf("#64808B"),Background=ColorOf("#F5F8FA"),BorderBrush=ColorOf("#E3EBEE"),HorizontalAlignment=HorizontalAlignment.Left,Margin=new Thickness(0,0,0,6)};
      var tile=new Tile{Button=button,Id=id,Group=group,File=file,Name=name,Epoch=galleryEpoch,Kind=Kind,Local=local};
      tiles.Add(tile);card.Children.Add(button);
      BitmapSource bitmap;
      if(pictures.TryGetValue(file,out bitmap))FillTile(tile,bitmap);
      button.Loaded+=(s,e)=>CheckGallery();
      button.Click+=(s,e)=>{
        var surface=button.Content as Border;
        if(surface!=null){Enlarge(name,(BitmapSource)((Image)surface.Child).Source);return;}
        tile.Done=false;CheckGallery();
      };
    }
    var line=new DockPanel();
    if(local){
      var folder=new Button{Content="打开目录",MinHeight=30,FontSize=13,Padding=new Thickness(10,5,10,5),
        Margin=new Thickness(12,0,0,0),Foreground=ColorOf("#087568"),BorderBrush=ColorOf("#D3E4E0"),ToolTip="在资源管理器中查看本机副本"};
      DockPanel.SetDock(folder,Dock.Right);line.Children.Add(folder);
      folder.Click+=async(s,e)=>await Run(async()=>OpenFolder((string)await api.Call("downloadDirectory",new{id,archive=group,file})));
    }else if(download){
      var button=new Button{Content="↓  下载",MinHeight=30,FontSize=13,Padding=new Thickness(11,5,11,5),
        Margin=new Thickness(16,0,0,0),Foreground=ColorOf("#087568"),BorderBrush=ColorOf("#D3E4E0"),ToolTip="下载完整文件到本机"};
      DockPanel.SetDock(button,Dock.Right);line.Children.Add(button);
      button.Click+=async(s,e)=>await Run(()=>Download(id,group,file));
    }
    var icon=Text(preview?"\uEB9F":"\uE8A5",18,"#487A76");icon.FontFamily=new FontFamily("Segoe MDL2 Assets");
    icon.Margin=new Thickness(0,0,10,0);icon.VerticalAlignment=VerticalAlignment.Center;line.Children.Add(icon);
    var info=new StackPanel{VerticalAlignment=VerticalAlignment.Center,MinWidth=120,MaxWidth=260};
    var display=Text(name,13,"#213C4D");display.FontWeight=FontWeights.Medium;display.TextTrimming=TextTrimming.CharacterEllipsis;
    display.TextWrapping=TextWrapping.NoWrap;info.Children.Add(display);
    info.Children.Add(Text(SizeOf(size)+(local?"  ·  本机副本":archived?"  ·  历史附件":""),11,"#627A88"));line.Children.Add(info);
    card.Children.Add(new Border{CornerRadius=new CornerRadius(11),Background=ColorOf("#F5F8F9"),Child=line,ToolTip=name,Padding=new Thickness(12,8,10,8)});
    return card;
  }
 }
}
