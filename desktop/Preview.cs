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
         Console.WriteLine("PASS: WPF / embedded worker / isolated profile / UTF-8 / invalid code");
       }catch(Exception e){failure=e;}
       finally{if(api!=null)api.Dispose();frame.Continue=false;}
     });
     Dispatcher.PushFrame(frame);
     if(failure!=null)throw failure;
     var state=new {peer="10.23.4.51",root=@"C:\Example",receiving=false,hasController=false,trusted=false,legacy=true,write=false,plugin="0.1.0",ip="",ips=new[]{"10.23.4.50"}};
     Apply(state,true);
     Note("检测到旧版配对。请先关闭旧接收窗口，新版会保留本机历史记录。");
     Label("Machine").Text="WORKSTATION";
     var grid=(FrameworkElement)win.Content;
     foreach(string p in pages){
       Get<RadioButton>("Nav"+p).IsChecked=true;
       if(p!="Host")Note("");
       if(p=="Chat"){
         ClearChat();
         var now="2026-12-22T04:10:00.000Z";
         var f=new {id="file",name="素材清单.xlsx",size=2048};
         var chat=new {updated=now,current=true,status="completed",messages=new object[]{
           new {role="user",text="请整理项目里的素材，生成一份清单。",at=now,files=new object[0]},
           new {role="agent",text="清单已生成，包含文件名称、大小和修改时间。",at=now,files=new object[]{f}}
         }};
         DrawMessages(chat,"chat","archive");
         Show("NoChats",false);
         Get<ListBox>("Chats").Items.Add("  素材文件整理");
       }
       Snap(dir,grid,p,1030,703);
     }
     Get<RadioButton>("NavHost").IsChecked=true;
     Field("Prompt").Text="请检查项目中本周的更新，整理出一份摘要。";
     Label("Scope").Text=@"C:\Example · 只读";
     Show("Confirm",true);Snap(dir,grid,"Prompt",892,598);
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
