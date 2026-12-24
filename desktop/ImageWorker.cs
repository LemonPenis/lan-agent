using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;

namespace Lan {
 // A single job in a separate process. No filenames, commands or URLs are
 // accepted. Keep the output in memory until the entire image is valid.
 internal static class ImageWorker {
  const int MaxBytes=64*1024*1024,MaxHeader=65536,MaxPreview=1120000,MaxThumbnail=600*1024;
  const int InvalidCommand=2,InputSize=3,InvalidImage=4,Dimensions=5,
    EmptyMask=6,EncodingFailed=7,OutputFailed=8,InternalError=9;

  static List<PointF[]> Command(byte[] bytes,out bool thumbnail){
    thumbnail=false;
    string json=new System.Text.UTF8Encoding(false,true).GetString(bytes);
    // No command or valid value needs escaping or a type hint.
    if(json.IndexOf('\\')>=0||json.IndexOf('_')>=0)throw new FormatException();
    var parser=new JavaScriptSerializer{MaxJsonLength=MaxHeader,RecursionLimit=8};
    var cmd=parser.DeserializeObject(json) as IDictionary<string,object>;
    if(cmd==null||cmd.Count!=1)throw new FormatException();
    object value;
    if(cmd.TryGetValue("preview",out value)&&true.Equals(value))return null;
    if(cmd.TryGetValue("thumbnail",out value)&&true.Equals(value)){thumbnail=true;return null;}
    if(!cmd.TryGetValue("polygons",out value))throw new FormatException();
    var shapes=value as IList;
    if(shapes==null||shapes.Count<1||shapes.Count>64)throw new FormatException();
    var result=new List<PointF[]>();
    int total=0;
    foreach(object item in shapes){
      var polygon=item as IList;
      if(polygon==null||polygon.Count<3||(total+=polygon.Count)>4096)throw new FormatException();
      var points=new PointF[polygon.Count];
      for(int i=0;i<points.Length;i++){
        var p=polygon[i] as IList;
        if(p==null||p.Count!=2||!(p[0] is int)||!(p[1] is int))throw new FormatException();
        int x=(int)p[0],y=(int)p[1];
        if(x<0||x>1000||y<0||y>1000)throw new FormatException();
        points[i]=new PointF(x,y);
      }
      result.Add(points);
    }
    return result;
  }

  static int U16(byte[] b,int p,bool little){
    return little?b[p]|(b[p+1]<<8):(b[p]<<8)|b[p+1];
  }
  static int I32(byte[] b,int p,bool little){
    int a=U16(b,p,little),c=U16(b,p+2,little);
    return little?a|(c<<16):(a<<16)|c;
  }
  // Only inspect the orientation field in the first TIFF directory. The
  // metadata itself is never copied to the newly allocated output bitmap.
  static int Orientation(byte[] b,int start,int end){
    if(end-start<10)return 1;
    bool le=b[start]==73;
    if((!le&&b[start]!=77)||b[start]!=b[start+1]||U16(b,start+2,le)!=42)return 1;
    int offset=I32(b,start+4,le);
    if(offset<8||offset>end-start-2)return 1;
    int p=start+offset,count=U16(b,p,le);
    for(p+=2;count>0&&p<=end-12;count--,p+=12){
      if(U16(b,p,le)==274&&U16(b,p+2,le)==3&&I32(b,p+4,le)==1){
        int value=U16(b,p+8,le);
        return value>=1&&value<=8?value:1;
      }
    }
    return 1;
  }

  // Reject large or unsupported raster headers before invoking the decoder.
  static ImageFormat Header(byte[] b,int n,out int w,out int h,out int orientation){
    w=h=0;orientation=1;
    if(n<26)return null;
    if(I32(b,0,false)==unchecked((int)0x89504e47)&&I32(b,4,false)==0x0d0a1a0a&&
        I32(b,8,false)==13&&I32(b,12,false)==0x49484452){
      w=I32(b,16,false);h=I32(b,20,false);
      for(int pos=33;pos<=n-12;){
        int length=I32(b,pos,false);
        if(length<0||length>n-pos-12)return null;
        if(I32(b,pos+4,false)==0x65584966){
          orientation=Orientation(b,pos+8,pos+8+length);break;
        }
        pos+=length+12;
      }
      return ImageFormat.Png;
    }
    if(I32(b,0,false)==0x47494638&&(b[4]==55||b[4]==57)&&b[5]==97){
      w=U16(b,6,true);h=U16(b,8,true);return ImageFormat.Gif;
    }
    if(b[0]==66&&b[1]==77){
      int dib=I32(b,14,true);
      if(dib==12){w=U16(b,18,true);h=U16(b,20,true);}
      else if(dib>=40&&dib<=n-14){
        w=I32(b,18,true);h=I32(b,22,true);
        if(h<0&&h!=int.MinValue)h=-h;
      }else return null;
      return ImageFormat.Bmp;
    }
    if(b[0]!=255||b[1]!=216)return null;
    for(int p=2;p<=n-4;){
      if(b[p++]!=255)return null;
      while(p<n&&b[p]==255)p++;
      if(p>n-3)return null;
      int marker=b[p++],len=U16(b,p,false);
      if(len<2||len>n-p)return null;
      if(marker==218)return w>0&&h>0?ImageFormat.Jpeg:null;
      if(marker>=192&&marker<=194&&len>=8){
        h=U16(b,p+3,false);w=U16(b,p+5,false);
      }else if(marker==225&&len>=8&&I32(b,p+2,false)==0x45786966&&U16(b,p+6,false)==0)
        orientation=Orientation(b,p+8,p+len);
      p+=len;
    }
    return null;
  }

  static bool Preview(Image original,MemoryStream output,bool thumbnail){
    ImageCodecInfo codec=thumbnail?null:Array.Find(ImageCodecInfo.GetImageEncoders(),c=>c.FormatID==ImageFormat.Jpeg.Guid);
    if(!thumbnail&&codec==null)return false;
    for(int side=thumbnail?720:1920;side>=64;side=side*3/4){
      double scale=Math.Min(1.0,(double)side/Math.Max(original.Width,original.Height));
      int w=Math.Max(1,(int)Math.Round(original.Width*scale)),h=Math.Max(1,(int)Math.Round(original.Height*scale));
      using(var image=new Bitmap(w,h,thumbnail?PixelFormat.Format32bppArgb:PixelFormat.Format24bppRgb)){
        using(var g=Graphics.FromImage(image))
        using(var attr=new ImageAttributes()){
          if(thumbnail)g.CompositingMode=CompositingMode.SourceCopy;
          else g.Clear(Color.White);
          g.InterpolationMode=InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode=PixelOffsetMode.Half;
          attr.SetWrapMode(WrapMode.TileFlipXY);
          g.DrawImage(original,new Rectangle(0,0,w,h),0,0,original.Width,original.Height,GraphicsUnit.Pixel,attr);
        }
        output.SetLength(0);output.Position=0;
        if(thumbnail){
          image.Save(output,ImageFormat.Png);
          if(output.Length<=MaxThumbnail)return true;
          continue;
        }
        using(var args=new EncoderParameters(1)){
          args.Param[0]=new EncoderParameter(Encoder.Quality,90L);
          image.Save(output,codec,args);
          if(output.Length<=MaxPreview)return true;
        }
      }
    }
    return false;
  }

  // Scan the coverage mask in strips so a full second mask is never needed.
  // Multiplying source alpha preserves translucent pixels. Discard hidden RGB.
  static bool ApplyMask(Bitmap target,GraphicsPath path){
    int w=target.Width,h=target.Height,strip=Math.Min(256,h);
    var pixels=new int[w];var mask=new int[w];
    bool visible=false;
    using(var tile=new Bitmap(w,strip,PixelFormat.Format32bppArgb)){
      var dst=target.LockBits(new Rectangle(0,0,w,h),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
      try{
        for(int top=0;top<h;top+=strip){
          using(var g=Graphics.FromImage(tile)){
            g.Clear(Color.Transparent);
            g.SmoothingMode=SmoothingMode.AntiAlias;
            g.PixelOffsetMode=PixelOffsetMode.Half;
            g.TranslateTransform(0,-top);
            g.FillPath(Brushes.White,path);
          }
          int rows=Math.Min(strip,h-top);
          var src=tile.LockBits(new Rectangle(0,0,w,rows),ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
          try{
            for(int y=0;y<rows;y++){
              IntPtr row=IntPtr.Add(dst.Scan0,(top+y)*dst.Stride);
              Marshal.Copy(row,pixels,0,w);
              Marshal.Copy(IntPtr.Add(src.Scan0,y*src.Stride),mask,0,w);
              for(int x=0;x<w;x++){
                int a=(((pixels[x]>>24)&255)*((mask[x]>>24)&255)+127)/255;
                pixels[x]=a==0?0:(pixels[x]&0xffffff)|(a<<24);
                visible|=a>0;
              }
              Marshal.Copy(pixels,0,row,w);
            }
          }finally{tile.UnlockBits(src);}
        }
      }finally{target.UnlockBits(dst);}
    }
    return visible;
  }

  public static int Run(){
    int stage=InvalidCommand;
    try{
      if(!Console.IsInputRedirected||!Console.IsOutputRedirected)return InvalidCommand;
      using(var reader=new BinaryReader(Console.OpenStandardInput()))
      using(var input=new MemoryStream()){
        int length=reader.ReadInt32();
        if(length<1||length>MaxHeader)return InvalidCommand;
        var json=reader.ReadBytes(length);
        if(json.Length!=length)return InvalidCommand;
        bool thumbnail;
        var shapes=Command(json,out thumbnail);
        stage=InputSize;
        var block=new byte[65536];
        int count;
        while((count=reader.Read(block,0,block.Length))>0){
          if(input.Length+count>MaxBytes)return InputSize;
          input.Write(block,0,count);
        }
        if(input.Length==0)return InputSize;
        stage=InvalidImage;
        int w,h,orientation;
        var fmt=Header(input.GetBuffer(),(int)input.Length,out w,out h,out orientation);
        if(fmt==null)return InvalidImage;
        if(w<1||h<1||w>32767||h>32767||(long)w*h>64000000)return Dimensions;
        input.Position=0;
        using(var original=Image.FromStream(input,false,false))
        using(var output=new MemoryStream(new byte[shapes==null?16*1024*1024:MaxBytes],0,
                         shapes==null?16*1024*1024:MaxBytes,true,true)){
          if(original.RawFormat.Guid!=fmt.Guid||original.Width!=w||original.Height!=h)return InvalidImage;
          if(orientation!=1)original.RotateFlip((RotateFlipType)new[]{0,0,4,2,6,5,1,7,3}[orientation]);
          w=original.Width;h=original.Height;
          output.SetLength(0);
          stage=EncodingFailed;
          if(shapes==null){
            if(!Preview(original,output,thumbnail))return EncodingFailed;
          }else{
            stage=EmptyMask;
            using(var cutout=new Bitmap(w,h,PixelFormat.Format32bppArgb))
            using(var path=new GraphicsPath(FillMode.Alternate)){
              using(var g=Graphics.FromImage(cutout)){
                g.CompositingMode=CompositingMode.SourceCopy;
                g.DrawImage(original,new Rectangle(0,0,w,h),0,0,w,h,GraphicsUnit.Pixel);
              }
              foreach(var points in shapes){
                for(int i=0;i<points.Length;i++)
                  points[i]=new PointF(points[i].X*w/1000f,points[i].Y*h/1000f);
                path.AddPolygon(points);
              }
              if(!ApplyMask(cutout,path))return EmptyMask;
              stage=EncodingFailed;
              cutout.Save(output,ImageFormat.Png);
            }
          }
          if(output.Length<1||output.Length>MaxBytes)return EncodingFailed;
          stage=OutputFailed;
          using(var stdout=Console.OpenStandardOutput()){
            output.WriteTo(stdout);stdout.Flush();
          }
          return 0;
        }
      }
    }catch(OutOfMemoryException){return InternalError;}
    catch(Exception){return stage;}
  }
 }
}
