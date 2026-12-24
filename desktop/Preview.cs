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
     using(var bitmap=new System.Drawing.Bitmap(570,290))
     using(var g=System.Drawing.Graphics.FromImage(bitmap)){
       g.Clear(System.Drawing.Color.FromArgb(218,238,247));
       Mountains(g);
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
         if((string)await api.Call("imageFolder")!=""||AvailableName(dir,"sample.png")!="sample (2).png"||
            SuggestedImageName("抠图-56e86a39-f7cc-4eb7-bb4b-48cc327ce8d6.png",".png")!="抠图.png"||
            SuggestedImageName(@"..\CON.png",".png")!="图片.png"||
            SuggestedImageName("风景 夏日.JPG",".jpg")!="风景 夏日.jpg")throw new Exception("Unsafe image suggestion");
         Console.WriteLine("PASS: save original / initial directory / collision and name handling");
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
     var state=new {deviceId="8C06-56B4-24A7",peerDeviceId="E753-BA34-FD43",name="工作电脑",node="24.15.0",pairing=false,discovering=false,controllers=new object[0],peerName="视频工作站",peer="10.23.4.51",peerId="test",connection=new {state="online",paused=false,mode="workspace-write",direct=true,busy=false},direct=false,controller="",root=@"C:\Example",receiving=false,temporary=false,hasController=false,trusted=false,legacy=true,write=false,plugin="0.1.0",ip="",ips=new[]{"10.23.4.50"}};
     Apply(state,true);
     Note("检测到旧版配对。请先关闭旧接收窗口，新版会保留本机历史记录。");
     if(Label("Machine").Text!="工作电脑")throw new Exception("Display name missing");
     EmojiSelfTest();
     var grid=(FrameworkElement)win.Content;
     foreach(string p in pages){
       Get<RadioButton>("Nav"+p).IsChecked=true;
       if(p!="Host")Note("");
       if(p=="Chat"){
         ClearChat();
         var now="2026-12-22T04:10:00.000Z";
         if(Shown("StandardRail")||!Shown("HistoryPanel"))throw new Exception("Unexpected extra rail");
         Field("Draft").Text="测试一下";Field("Draft").Select(2,2);InsertEmoji("🧑🏽‍💻");
         if(Field("Draft").Text!="测试🧑🏽‍💻"||Field("Draft").CaretIndex!=Field("Draft").Text.Length)throw new Exception("Emoji insertion");
         Field("Draft").Clear();
         var f=new {id="file",name="透明图标.png",size=511180,local=false};
         selectedTitle="提取山峰图标，保留透明背景";
         var chat=new {updated=now,current=true,partial="",status="completed",messages=new object[]{
           new {role="user",text="把山峰和太阳抠出来，背景设为透明 ☀️",media=new object[]{new {name="日出.png",kind="image",thumb=picture.thumb,size=1245000,count=1}},at=now,files=new object[0]},
           new {role="system",text="已将原件保存到被控端项目\nLAN-Input/test/1-日出.png",inputFolder="",at=now,files=new object[0]},
           new {role="agent",text="✅ 已保留 **山峰和太阳**，背景已设为透明。\n\n可以点击图片放大，切换底色检查边缘。",at=now,files=new object[]{f}}
         }};
         pictures[f.id]=DemoResult();
         current="chat";archive="archive";
         DrawMessages(chat,"chat","archive");
         var sent=new object[]{
           new {id="chat",archive="archive",title=selectedTitle,current=true,status="completed",source="",updated=now},
           new {id="design",archive="archive",title="🎨 整理设计参考",current=true,status="completed",source="",updated="2026-12-21T03:35:00Z"},
           new {id="old",archive="old",title="检查项目中的文件",current=false,status="completed",source="",updated="2026-12-18T05:42:00Z"}};
         var inbox=new object[]{
           new {id="chat",archive="archive",title="导出字幕和时间轴",current=true,status="completed",source="书房笔记本",updated="2026-12-21T05:23:00Z"},
           new {id="more",archive="other",title="新版本的安装说明",current=true,status="completed",source="设计工作站",updated="2026-12-20T09:12:00Z"}};
         DisplayRows(sent,inbox);
         var list=Get<ListBox>("Chats");
         if(list.Items.Count!=5||list.SelectedIndex!=0||((Recent)((ListBoxItem)list.Items[1]).Tag).Kind!="inbox")throw new Exception("Recent sort or direction");
         SetFilter("inbox");Field("Search").Text="书房";
         if(((ListBoxItem)list.Items[0]).Visibility!=Visibility.Collapsed||((ListBoxItem)list.Items[1]).Visibility!=Visibility.Visible)throw new Exception("Conversation filter");
         SetFilter("");Field("Search").Clear();
         if(tiles.Count!=1||!tiles[0].Done)throw new Exception("Image preview missing");
         var card=(StackPanel)tiles[0].Button.Parent;
         var actions=(DockPanel)((Border)card.Children[1]).Child;
         if(((Button)actions.Children[0]).Content.ToString()!="另存为")throw new Exception("Missing save action");
         Snap(dir,grid,p+"Wide",1190,860);
         chosen.Add(new Chosen{path=sample,item=picture});RenderAttachments();
         if(!Shown("MediaChoice")||!IsChecked("Originals")||OriginalPolicy(false)!=""||OriginalPolicy(true)!="none")throw new Exception("Missing default image original");
         if(!Label("MediaHint").Text.Contains("LAN-Input"))throw new Exception("Missing save hint");
         Snap(dir,grid,p+"Attachment",1100,820);
         chosen.Add(new Chosen{path="preview.mp4",item=new MediaData{kind="video",name="片段.mp4",frames=picture.frames,size=2345678,thumb=picture.thumb}});RenderAttachments();
         if(OriginalPolicy(false)!="image")throw new Exception("Unexpected automatic video upload");
         Get<CheckBox>("Originals").IsChecked=false;
         if(OriginalPolicy(false)!="none")throw new Exception("Preview override");
         Get<CheckBox>("VideoOriginals").IsChecked=true;
         if(OriginalPolicy(false)!="video")throw new Exception("Video opt-in");
         Field("Draft").Text="窗口内草稿";StashDraft();
         if(chosen.Count!=0||Field("Draft").Text!=""||drafts.Count!=1)throw new Exception("Stash draft");
         RestoreDraft();
         if(chosen.Count!=2||Field("Draft").Text!="窗口内草稿"||OriginalPolicy(false)!="video"||drafts.Count!=0)throw new Exception("Restore draft");
         Field("Draft").Clear();ClearMedia();
         Console.WriteLine("PASS: single conversation list / search / image result / drafts / independent photo and video originals");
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
     RenderConnection(new {state="online",paused=true,mode="workspace-write"});
     if(Shown("Composer")||!Shown("ResumeBanner")||Shown("PausePeer"))throw new Exception("Pause controls missing");
     RenderConnection(state.connection);
     if(Shown("ResumeBanner")||!Shown("PausePeer"))throw new Exception("Resume failed");
     Console.WriteLine("PASS: reconnect, pause and resume controls");
     Get<RadioButton>("NavHost").IsChecked=true;
     var samples=new object[]{
       new {id="one",deviceId="82D3-BE29-89A6",name="书房笔记本",ip="10.23.4.51",auto=true,temporary=false,online=true,windowOpen=true,paused=false,seen=1L,busy=false},
       new {id="two",deviceId="71BE-9E6A-85C2",name="剪辑电脑",ip="10.23.4.53",auto=true,temporary=false,online=true,windowOpen=true,paused=false,seen=1L,busy=true},
       new {id="three",deviceId="",name="剪辑电脑",ip="10.23.4.59",auto=false,temporary=false,online=false,windowOpen=false,paused=false,seen=0L,busy=false}
     };
     var bound=new {deviceId="E753-BA34-FD43",peerDeviceId="",name="视频工作站",node="24.15.0",pairing=false,discovering=false,controllers=samples,peerName="",peer="",peerId="",direct=true,controller="STUDIO-PC",root=@"C:\Example",receiving=true,temporary=false,hasController=true,trusted=true,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}};
     Label("Match").Text="已配对";
     Apply(bound,true);
     if(Shown("PairedCard")||Label("Match").Text.Contains("已配对"))throw new Exception("Stale pairing status");
     if(!Shown("Copy")||Get<StackPanel>("Controllers").Children.Count!=3||!Btn("Rotate").IsEnabled||!direct||!receiving)throw new Exception("Unexpected direct controls");
     Snap(dir,grid,"Direct",1070,896);
     Console.WriteLine("PASS: direct host, change pairing and stop controls");
     Apply(new {deviceId="E753-BA34-FD43",peerDeviceId="",name="视频工作站",node="24.15.0",pairing=false,discovering=false,controllers=new object[]{samples[2]},peerName="",peer="",peerId="",direct=false,controller="STUDIO-PC",root=@"C:\Example",receiving=false,temporary=false,hasController=true,trusted=false,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}},true);
     Snap(dir,grid,"EnableDirect",1030,730);
     Apply(new {deviceId="E753-BA34-FD43",peerDeviceId="",name="视频工作站",node="24.15.0",pairing=false,discovering=true,controllers=new object[0],peerName="",peer="",peerId="",direct=false,controller="",root=@"C:\Example",receiving=true,temporary=false,hasController=false,trusted=false,legacy=false,write=false,plugin="0.6.0",ip="10.23.4.50",ips=new[]{"10.23.4.50"}},true);
     Label("Activity").Text="正在等待操控端请求。";
     OnNotice("pairConfirm",new {token="first",deviceId="A352-78A6-BE15",restored=false,name="STUDIO-PC",ip="10.23.4.51",match="12345 67890",write=false});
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
   static void Mountains(System.Drawing.Graphics g){
       g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
       g.FillEllipse(System.Drawing.Brushes.SandyBrown,289,26,148,148);
       g.FillPolygon(System.Drawing.Brushes.DarkSlateGray,new[]{new System.Drawing.Point(43,253),new System.Drawing.Point(218,38),new System.Drawing.Point(398,253)});
       g.FillPolygon(System.Drawing.Brushes.LightSeaGreen,new[]{new System.Drawing.Point(194,253),new System.Drawing.Point(367,110),new System.Drawing.Point(525,253)});
       g.FillPolygon(System.Drawing.Brushes.MintCream,new[]{new System.Drawing.Point(160,109),new System.Drawing.Point(218,38),new System.Drawing.Point(277,109),new System.Drawing.Point(238,94),new System.Drawing.Point(212,119),new System.Drawing.Point(191,93)});
   }
   static BitmapSource DemoResult(){
     using(var bitmap=new System.Drawing.Bitmap(570,290))
     using(var g=System.Drawing.Graphics.FromImage(bitmap))
     using(var stream=new MemoryStream()){
       Mountains(g);
       bitmap.Save(stream,System.Drawing.Imaging.ImageFormat.Png);
       return Decode(Convert.ToBase64String(stream.ToArray()),0);
     }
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
