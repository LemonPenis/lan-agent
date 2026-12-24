#if PREVIEW
using System;
using System.IO;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Controls;
using System.Windows.Threading;
using System.Threading.Tasks;
namespace Lan {
 internal partial class Shell {
   void Preview(string dir){
     Directory.CreateDirectory(dir);
     var frame=new DispatcherFrame();
     Exception failure=null;
     var sample=Path.Combine(dir,"sample.png");
     using(var bitmap=new System.Drawing.Bitmap(360,205))
     using(var g=System.Drawing.Graphics.FromImage(bitmap)){
       g.Clear(System.Drawing.Color.FromArgb(27,79,99));
       g.FillEllipse(System.Drawing.Brushes.LightSeaGreen,175,25,225,220);
       g.FillEllipse(System.Drawing.Brushes.PeachPuff,40,30,90,90);
       g.FillEllipse(System.Drawing.Brushes.Teal,-25,95,325,260);
       bitmap.Save(sample,System.Drawing.Imaging.ImageFormat.Png);
     }
     var picture=Picture(new FileInfo(sample));
     win.Dispatcher.InvokeAsync(async()=>{
       try{
         api=new Bridge(win.Dispatcher);
         var initial=await api.Call("state");
         Apply(initial,true);
         if(receiving||paired)throw new Exception("Unexpected non-empty profile");
         var records=(object[])await api.Call("list",new{kind="mirror"});
         if(records.Length!=0)throw new Exception("Unexpected records");
         try {await api.Call("pair",new {code="不正确的测试内容"});throw new Exception("Invalid pairing accepted");}
         catch(Exception ex){if(!ex.Message.Contains("无效"))throw;}
         try{await api.Call("ask",new{prompt="预览测试",media=new[]{picture}});throw new Exception("Missing peer expected");}
         catch(Exception ex){if(!ex.Message.Contains("配对"))throw;}
         string log=await api.Call("export");
         if(!log.Contains("本机诊断日志")||log.Contains("预览测试")||log.Contains(sample))throw new Exception("Unsafe diagnostic log");
         Console.WriteLine("PASS: diagnostic export / private inputs excluded");
         Console.WriteLine("PASS: WPF / embedded worker / isolated profile / UTF-8 / media serialization / invalid code");
       }catch(Exception e){failure=e;}
       finally{if(api!=null)api.Dispose();frame.Continue=false;}
     });
     Dispatcher.PushFrame(frame);
     if(failure!=null)throw failure;
     var state=new {name="工作电脑",node="24.15.0",pairing=false,discovering=false,controllers=new object[0],peerName="视频工作站",peer="10.23.4.51",peerId="test",connection=new {state="online",paused=false,mode="read-only",direct=true,busy=false},direct=false,controller="",root=@"C:\Example",receiving=false,temporary=false,hasController=false,trusted=false,legacy=true,write=false,plugin="0.1.0",ip="",ips=new[]{"10.23.4.50"}};
     Apply(state,true);
     Note("检测到旧版配对。请先关闭旧接收窗口，新版会保留本机历史记录。");
     if(Label("Machine").Text!="工作电脑")throw new Exception("Display name missing");
     var grid=(FrameworkElement)win.Content;
     foreach(string p in pages){
       Get<RadioButton>("Nav"+p).IsChecked=true;
       if(p!="Host")Note("");
       if(p=="Chat"){
         ClearChat();
         var now="2026-12-22T04:10:00.000Z";
         var f=new {id="file",name="交互评审.md",size=2048};
         selectedTitle="移动端交互设计评审";
         var chat=new {updated=now,current=true,partial="",status="completed",messages=new object[]{
           new {role="user",text="请帮我整理这段演示视频的设计建议。",media=new object[]{new {name="移动端演示.mp4",kind="video",thumb=picture.thumb,size=12450000,count=8}},at=now,files=new object[0]},
           new {role="agent",text="## 交互体验建议\n首屏信息已经很清楚，可以优先调整 **操作反馈** 和 **阅读节奏**。\n\n- 提高主要按钮的对比度\n- 为切换动画增加 `ease-out` 缓动\n\n> 建议先在较小的屏幕上验证效果。",at=now,files=new object[]{f}}
         }};
         DrawMessages(chat,"chat","archive");
         Show("NoChats",false);
         var list=Get<ListBox>("Chats");filling=true;
         foreach(string title in new[]{selectedTitle,"整理参考素材","检查项目文件"}){
           var col=new StackPanel();
           col.Children.Add(Text(title,13,"#263E52"));var date=Text("已完成     12/22 12:10",11,"#667D8E");date.Margin=new Thickness(0,4,0,0);col.Children.Add(date);
           list.Items.Add(new ListBoxItem{Content=col});
         }
         list.SelectedIndex=0;filling=false;
         Snap(dir,grid,p+"Wide",1190,836);
         chosen.Add(new Chosen{path=sample,item=picture});RenderAttachments();
         if(!Shown("MediaChoice")||IsChecked("Originals"))throw new Exception("Missing media choice");
         Snap(dir,grid,p+"Attachment",1100,820);
         Get<CheckBox>("Originals").IsChecked=true;
         if(!Label("MediaHint").Text.Contains("LAN-Input"))throw new Exception("Missing save hint");
         var flow=Markdown("## 短视频画面分析\\n| 时间 | 画面 |\\n| --- | --- |\\n| 开场 | **标志** |\\n| 中段 | 主画面 |\\n\\n~~~js\\nconst a = 3;\\nreturn a;\\n~~~".Replace("\\n","\n"));
         if(!(flow is RichTextBox))throw new Exception("Markdown renderer failed");
         Get<StackPanel>("Messages").Children.Clear();Get<StackPanel>("Messages").Children.Add(flow);
         Snap(dir,grid,p+"Code",900,670);
         ClearMedia();DrawMessages(chat,"chat","archive");
       }
       Snap(dir,grid,p,1030,703);
     }
     Get<RadioButton>("NavChat").IsChecked=true;
     RenderConnection(new {state="offline",reason="暂时无法验证连接。",paused=false});
     if(!Shown("ResumeBanner"))throw new Exception("Missing reconnect button");
     Snap(dir,grid,"Reconnect",1030,703);
     RenderConnection(new {state="online",paused=true});
     if(Shown("Composer")||!Shown("ResumeBanner")||Shown("PausePeer"))throw new Exception("Pause controls missing");
     RenderConnection(state.connection);
     if(Shown("ResumeBanner")||!Shown("PausePeer"))throw new Exception("Resume failed");
     Console.WriteLine("PASS: reconnect, pause and resume controls");
     Get<RadioButton>("NavHost").IsChecked=true;
     var samples=new object[]{
       new {id="one",name="书房笔记本",ip="10.23.4.51",auto=true,temporary=false,online=true,windowOpen=true,paused=false,seen=1L,busy=false},
       new {id="two",name="剪辑电脑",ip="10.23.4.53",auto=true,temporary=false,online=true,windowOpen=true,paused=false,seen=1L,busy=true},
       new {id="three",name="剪辑电脑",ip="10.23.4.59",auto=false,temporary=false,online=false,windowOpen=false,paused=false,seen=0L,busy=false}
     };
     var bound=new {name="视频工作站",node="24.15.0",pairing=false,discovering=false,controllers=samples,peerName="",peer="",peerId="",direct=true,controller="STUDIO-PC",root=@"C:\Example",receiving=true,temporary=false,hasController=true,trusted=true,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}};
     Label("Match").Text="已配对";
     Apply(bound,true);
     if(Shown("PairedCard")||Label("Match").Text.Contains("已配对"))throw new Exception("Stale pairing status");
     if(!Shown("Copy")||Get<StackPanel>("Controllers").Children.Count!=3||!Btn("Rotate").IsEnabled||!direct||!receiving)throw new Exception("Unexpected direct controls");
     Snap(dir,grid,"Direct",1070,896);
     Console.WriteLine("PASS: direct host, change pairing and stop controls");
     Apply(new {name="视频工作站",node="24.15.0",pairing=false,discovering=false,controllers=new object[]{samples[2]},peerName="",peer="",peerId="",direct=false,controller="STUDIO-PC",root=@"C:\Example",receiving=false,temporary=false,hasController=true,trusted=false,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}},true);
     Snap(dir,grid,"EnableDirect",1030,730);
     Apply(new {name="视频工作站",node="24.15.0",pairing=false,discovering=true,controllers=new object[0],peerName="",peer="",peerId="",direct=false,controller="",root=@"C:\Example",receiving=true,temporary=false,hasController=false,trusted=false,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}},true);
     Label("Activity").Text="正在等待操控端请求。";
     OnNotice("pairConfirm",new {token="first",name="STUDIO-PC",ip="10.23.4.51",match="12345 67890",write=false});
     if(!Shown("PairDirect"))throw new Exception("Direct option missing");
     Snap(dir,grid,"First",892,610);
     OnNotice("dismiss",new {token="first"});
     Show("PairDirect",false);
     Label("ConfirmTitle").Text="收到远程任务";
     Field("Prompt").Text="请检查项目中本周的更新，整理出一份摘要。";
     Label("Scope").Text=@"C:\Example · 只读";
     Show("Confirm",true);Snap(dir,grid,"Prompt",892,598);
     OnNotice("confirm",new {token="test",archive=true,write=false,prompt="操控端请求下载当前项目的 ZIP 压缩包。\n\n18 个文件 · 21.62 MiB · 跳过 2 项\n包含项目内普通文件、图片、视频、输入及输出素材。已排除点开头的文件和目录、链接及部分常见密钥文件，其他文件可能含有私人信息。\n\n本次允许仅对这个压缩包有效。"});
     if(!Shown("Confirm")||Shown("Trust")||Shown("PairDirect")||!zipQuestion)throw new Exception("Unexpected ZIP approval controls");
     Snap(dir,grid,"ZipPrompt",892,598);
     OnNotice("dismiss",new {token="test"});
     OnNotice("confirm",new {token="task",archive=false,write=false,prompt="检查项目"});
     if(!Shown("Trust")||zipQuestion)throw new Exception("Chat trust unavailable");
     Console.WriteLine("PASS: project ZIP requires separate one-time approval");
   }
   void Snap(string dir,FrameworkElement root,string name,int w,int h){
     root.Measure(new Size(w,h));root.Arrange(new Rect(0,0,w,h));root.UpdateLayout();
     var bmp=new RenderTargetBitmap(w,h,96,96,PixelFormats.Pbgra32);bmp.Render(root);
     var png=new PngBitmapEncoder();png.Frames.Add(BitmapFrame.Create(bmp));
     using(var file=File.Create(Path.Combine(dir,name+".png")))png.Save(file);
   }
 }
}
#endif
