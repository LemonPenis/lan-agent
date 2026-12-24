using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Lan {
 // WPF's .NET Framework text renderer draws only the monochrome layer of
 // color fonts. Ask Windows to shape a complete sequence into a small
 // transparent bitmap, then use it as the background of the original run.
 // Both selection and copying still operate on the original Unicode string.
 internal static class ColorEmoji {
  const int Width=192,Height=64;
  static readonly Dictionary<string,Brush> cache=new Dictionary<string,Brush>();
  static bool unsupported;
  static int newGlyphs;
  static readonly FontFamily face=new FontFamily("Segoe UI Emoji, Segoe UI Symbol, Microsoft YaHei UI");
  static int Code(string s,int i){
    if(i>=s.Length)return -1;
    return Char.IsSurrogatePair(s,i)?Char.ConvertToUtf32(s,i):s[i];
  }
  static bool Regional(int cp){return cp>=0x1f1e6&&cp<=0x1f1ff;}
  static bool Symbol(int cp){
    return cp>=0x1f000&&cp<=0x1faff||cp>=0x2600&&cp<=0x27bf||
      cp>=0x23e9&&cp<=0x23f3||cp>=0x23f8&&cp<=0x23fa||
      cp==0x231a||cp==0x231b||cp==0x2b50||cp==0x2b55||cp==0x2b1b||cp==0x2b1c;
  }
  static int End(string s,int start){
    int cp=Code(s,start),i=start+(cp>0xffff?2:1);
    if(cp=='#'||cp=='*'||(cp>='0'&&cp<='9')){
      if(Code(s,i)==0xfe0f)i++;
      return Code(s,i)==0x20e3?i+1:start;
    }
    if(Regional(cp))return Regional(Code(s,i))?i+2:i;
    if(!Symbol(cp)&&!(cp>=0xa9&&cp<=0x3299&&Code(s,i)==0xfe0f))return start;
    if(Code(s,i)==0xfe0e)return start; // explicit text presentation
    for(;;){
      if(Code(s,i)==0xfe0f)i++;
      int tone=Code(s,i);
      if(tone>=0x1f3fb&&tone<=0x1f3ff)i+=2;
      if(i-start>=24||Code(s,i)!=0x200d||!Symbol(Code(s,i+1)))return i;
      i+=Code(s,i+1)>0xffff?3:2;
    }
  }
  public static bool HasEmoji(string s){
    for(int i=0;i<s.Length;i+=Char.IsSurrogatePair(s,i)?2:1)if(End(s,i)>i)return true;
    return false;
  }
  // The budget belongs to the entire message, including table cells.
  // Beyond it use a single plain run even for untrusted, extremely long replies.
  public static void Append(InlineCollection output,string s,ref int budget){
    int start=0;
    for(int i=0;i<s.Length&&budget>0;){
      int end=End(s,i);
      if(end==i){i+=Char.IsSurrogatePair(s,i)?2:1;continue;}
      if(start<i)output.Add(new Run(s.Substring(start,i-start)));
      string cluster=s.Substring(i,end-i);
      var run=new Run(cluster){FontFamily=face,FontWeight=FontWeights.Normal,FontStyle=FontStyles.Normal};
      var brush=SystemParameters.HighContrast?null:Get(cluster);
      if(brush!=null){run.Foreground=Brushes.Transparent;run.Background=brush;}
      output.Add(run);
      start=i=end;budget--;
    }
    if(start<s.Length)output.Add(new Run(s.Substring(start)));
  }

  static Brush Get(string text){
    if(unsupported)return null;
    Brush brush;
    if(cache.TryGetValue(text,out brush))return brush;
    // A large emoji grid must not block a whole history refresh. Leave
    // excessive new symbols as searchable native text on that UI pass.
    if(newGlyphs>=32)return null;
    if(++newGlyphs==1)System.Windows.Threading.Dispatcher.CurrentDispatcher.InvokeAsync(()=>newGlyphs=0);
    try{
      brush=Draw(text);
      if(cache.Count>=256)cache.Clear();
      cache[text]=brush;
      return brush;
    }catch(Exception){
      ReleaseSurface();
      unsupported=true;
      return null;
    }
  }

  // Methods from the public IUnknown vtables in dwrite.h, d2d1.h and
  // wincodec.h. No WebView, font installation, file IO or image downloads.
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
  [DllImport("dwrite.dll",ExactSpelling=true)]
  static extern int DWriteCreateFactory(int type,ref Guid id,out IntPtr factory);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
  [DllImport("d2d1.dll",ExactSpelling=true)]
  static extern int D2D1CreateFactory(int type,ref Guid id,IntPtr options,out IntPtr factory);
  [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
  [DllImport("ole32.dll",ExactSpelling=true)]
  static extern int CoCreateInstance(ref Guid cls,IntPtr outer,int context,ref Guid id,out IntPtr instance);
  delegate int CreateTextFormat(IntPtr self,[MarshalAs(UnmanagedType.LPWStr)]string family,IntPtr collection,int weight,int style,int stretch,float size,[MarshalAs(UnmanagedType.LPWStr)]string locale,out IntPtr format);
  delegate int CreateBitmap(IntPtr self,int w,int h,ref Guid pixelFormat,int cacheMode,out IntPtr bitmap);
  delegate int CreateWicBitmapRenderTarget(IntPtr self,IntPtr bitmap,[In]int[] props,out IntPtr target);
  delegate int CreateSolidColorBrush(IntPtr self,[In]float[] color,IntPtr props,out IntPtr brush);
  delegate void BeginDraw(IntPtr self);
  delegate void Clear(IntPtr self,IntPtr clearColor);
  delegate void DrawText(IntPtr self,[MarshalAs(UnmanagedType.LPWStr)]string text,int length,IntPtr format,[In]float[] bounds,IntPtr brush,int options,int mode);
  delegate int EndDraw(IntPtr self,IntPtr tag1,IntPtr tag2);
  delegate int CopyPixels(IntPtr self,IntPtr region,int stride,int size,[Out]byte[] pixels);
  static T Method<T>(IntPtr obj,int index) where T:class{
    var pointer=Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj),index*IntPtr.Size);
    return (T)(object)Marshal.GetDelegateForFunctionPointer(pointer,typeof(T));
  }
  static void Check(int hr){Marshal.ThrowExceptionForHR(hr);}
  // One fixed-size reusable drawing surface on the WPF UI thread. Creating
  // a new software render target per character stalls long conversations.
  static IntPtr format,bitmap,target,ink;
  static readonly byte[] pixels=new byte[Width*Height*4];
  static void ReleaseSurface(){
    foreach(var ptr in new[]{ink,target,bitmap,format})if(ptr!=IntPtr.Zero)Marshal.Release(ptr);
    ink=target=bitmap=format=IntPtr.Zero;
  }
  static void CreateSurface(){
    IntPtr dw=IntPtr.Zero,d2=IntPtr.Zero,wic=IntPtr.Zero;
    try{
      var write=new Guid("b859ee5a-d838-4b5b-a2e8-1adc7d93db48");
      var draw=new Guid("06152247-6f50-465a-9245-118bfd3b6007");
      var cls=new Guid("cacaf262-9370-4615-a13b-9f5539da4c0a");
      var imaging=new Guid("ec5ec8a9-c395-4314-9c77-54d7a935ff70");
      var bgra=new Guid("6fddc324-4e03-4bfe-b185-3d77768dc910");
      Check(DWriteCreateFactory(0,ref write,out dw));
      Check(D2D1CreateFactory(0,ref draw,IntPtr.Zero,out d2));
      Check(CoCreateInstance(ref cls,IntPtr.Zero,1,ref imaging,out wic));
      Check(Method<CreateTextFormat>(dw,15)(dw,"Segoe UI Emoji",IntPtr.Zero,400,0,5,44,"en-us",out format));
      Check(Method<CreateBitmap>(wic,17)(wic,Width,Height,ref bgra,1,out bitmap));
      // D2D1_RENDER_TARGET_PROPERTIES: default target and DPI, BGRA8, premultiplied alpha.
      Check(Method<CreateWicBitmapRenderTarget>(d2,13)(d2,bitmap,new[]{0,87,1,0,0,0,0},out target));
      Check(Method<CreateSolidColorBrush>(target,8)(target,new[]{0.1f,0.2f,0.24f,1f},IntPtr.Zero,out ink));
      System.Windows.Threading.Dispatcher.CurrentDispatcher.ShutdownStarted+=(s,e)=>ReleaseSurface();
    }finally{
      foreach(var ptr in new[]{wic,d2,dw})if(ptr!=IntPtr.Zero)Marshal.Release(ptr);
    }
  }
  static Brush Draw(string text){
    if(target==IntPtr.Zero)CreateSurface();
    Method<BeginDraw>(target,48)(target);
    Method<Clear>(target,47)(target,IntPtr.Zero);
    // D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT
    Method<DrawText>(target,27)(target,text,text.Length,format,new float[]{2,1,Width,Height},ink,4,0);
    Check(Method<EndDraw>(target,49)(target,IntPtr.Zero,IntPtr.Zero));
    Check(Method<CopyPixels>(bitmap,7)(bitmap,IntPtr.Zero,Width*4,pixels.Length,pixels));
    int l=Width,r=0;
    for(int p=3;p<pixels.Length;p+=4)if(pixels[p]!=0){
      int x=p/4%Width;l=Math.Min(x,l);r=Math.Max(x,r);
    }
    if(r<=l||r>Width-3)return null;
    // Keep a little vertical breathing room. Copy just the glyph so cached
    // brushes don't retain the wide shaping surface for every sequence.
    int stride=(r-l+1)*4,rows=56;
    var data=new byte[stride*rows];
    for(int y=0;y<rows;y++)Buffer.BlockCopy(pixels,((y+4)*Width+l)*4,data,y*stride,stride);
    var image=BitmapSource.Create(r-l+1,rows,96,96,PixelFormats.Pbgra32,null,data,stride);
    var brush=new ImageBrush(image){Stretch=Stretch.Uniform};
    brush.Freeze();
    return brush;
  }
 }
 internal partial class Shell {
  static void EmojiText(TextBlock block,string value){
    block.Text=value??"";
    if(!ColorEmoji.HasEmoji(block.Text))return;
    block.Inlines.Clear();
    int budget=48;
    ColorEmoji.Append(block.Inlines,value??"",ref budget);
  }

  static FrameworkElement QuestionText(string value){
    if(!ColorEmoji.HasEmoji(value))return new TextBox{Text=value,IsReadOnly=true,TextWrapping=TextWrapping.Wrap,
      FontSize=15,Foreground=ColorOf("#163F3C"),Background=Brushes.Transparent,BorderThickness=new Thickness(0),
      MinHeight=0,Padding=new Thickness(0),IsTabStop=false};
    var label=new TextBlock{FontSize=15,FontFamily=new FontFamily("Microsoft YaHei UI")};
    int budget=256;
    ColorEmoji.Append(label.Inlines,value,ref budget);
    // RichTextBox otherwise stretches short questions across the whole row.
    label.Measure(new Size(4096,Double.PositiveInfinity));
    double width=label.DesiredSize.Width;
    var p=new Paragraph{Margin=new Thickness(0),LineHeight=24};
    while(label.Inlines.FirstInline!=null)p.Inlines.Add(label.Inlines.FirstInline);
    var doc=new FlowDocument(p){FontFamily=label.FontFamily,FontSize=15,PagePadding=new Thickness(0),
      TextAlignment=TextAlignment.Left,Foreground=ColorOf("#163F3C")};
    var body=ReadOnlyDocument(doc,true);
    body.MaxWidth=Math.Ceiling(width)+10;
    return body;
  }
  static RichTextBox ReadOnlyDocument(FlowDocument doc,bool hasEmoji){
    var body=new RichTextBox(doc){IsReadOnly=true,IsDocumentEnabled=true,BorderThickness=new Thickness(0),Padding=new Thickness(0),
      VerticalScrollBarVisibility=ScrollBarVisibility.Disabled,HorizontalScrollBarVisibility=ScrollBarVisibility.Disabled,
      Background=Brushes.Transparent,IsUndoEnabled=false,IsTabStop=false,AllowDrop=false};
    body.PreviewMouseWheel+=(s,e)=>{
      DependencyObject parent=body;
      while((parent=VisualTreeHelper.GetParent(parent))!=null){
        var scroll=parent as ScrollViewer;
        if(scroll==null)continue;
        e.Handled=true;scroll.ScrollToVerticalOffset(scroll.VerticalOffset-e.Delta*.65);break;
      }
    };
    // Copy the selected characters instead of serializing raster brushes to
    // RTF. They are presentation details and may not survive rich pasting.
    if(hasEmoji)body.CommandBindings.Add(new System.Windows.Input.CommandBinding(System.Windows.Input.ApplicationCommands.Copy,(s,e)=>{
      if(body.Selection.IsEmpty)return;
      try{Clipboard.SetText(body.Selection.Text);e.Handled=true;}
      catch(ExternalException){}
    },(s,e)=>{e.CanExecute=!body.Selection.IsEmpty;e.Handled=true;}));
    return body;
  }

#if PREVIEW
  static void EmojiSelfTest(){
    const string sample="中文 🎨 🧑🏽‍💻 ❤️ ✅✅ 1️⃣";
    var title=new TextBlock();
    EmojiText(title,sample);
    if(title.Text!=sample)throw new Exception("Emoji title text changed");
    int count=0,colors=0;
    foreach(Inline inline in title.Inlines){
      if(inline.FontFamily.Source.StartsWith("Segoe UI Emoji"))count++;
      if(inline.Background is ImageBrush)colors++;
    }
    var question=QuestionText(sample) as RichTextBox;
    EmojiText(title,"普通标题");
    if(title.Text!="普通标题")throw new Exception("Emoji title reset failed");
    if(count!=6||question==null||new TextRange(question.Document.ContentStart,question.Document.ContentEnd).Text.TrimEnd()!=sample)
      throw new Exception("Emoji selection or grouping failed");
    Console.WriteLine("PASS: Unicode copy, variation selectors, skin tone, ZWJ and repeated emoji / color glyphs: "+colors);
  }
#endif
 }
}
