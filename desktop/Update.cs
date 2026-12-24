using System;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Lan {
 // The download URL and publisher are embedded in the installed app. No paths,
 // versions or build commands from peers or from unsigned metadata are accepted.
 internal sealed class Release {
  const string Url="https://codeload.github.com/LemonPenis/lan-agent/zip/refs/heads/main";
  const string Prefix="lan-agent-main/",Manifest="updates/release.txt",Signature="updates/release.sig";
  const int MB=1024*1024;
  readonly Dictionary<string,byte[]> files=new Dictionary<string,byte[]>(StringComparer.Ordinal);
  public readonly byte[] Zip;
  public readonly Version Version;
  public static readonly Version Current=new Version(Assembly.GetExecutingAssembly().GetName().Version.ToString(3));
  internal static byte[] Read(Stream input,int limit){
    using(var output=new MemoryStream()){
      var buf=new byte[65536];int n;
      while((n=input.Read(buf,0,buf.Length))>0){
        if(output.Length+n>limit)throw new InvalidDataException("更新包超过大小限制。");
        output.Write(buf,0,n);
      }
      return output.ToArray();
    }
  }
  public static Release Fetch(){return new Release(Download(Url,8*MB));}
  internal static byte[] Download(string url,int limit){
    ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
    var req=(HttpWebRequest)WebRequest.Create(url);
    req.UserAgent="LAN-Agent/"+Current;
    req.Timeout=req.ReadWriteTimeout=30000;
    req.AllowAutoRedirect=false;
    req.CachePolicy=new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
    try{
      using(var r=(HttpWebResponse)req.GetResponse())
      using(var stream=r.GetResponseStream()){
        if(r.StatusCode!=HttpStatusCode.OK)throw new IOException("GitHub 未返回完整发布包。");
        Check(r.ContentLength<=limit);
        return Read(stream,limit);
      }
    }catch(WebException ex){throw new IOException("无法从 GitHub 获取版本，请检查网络后重试。"+ex.Status);}
  }
  internal static void Check(bool ok){
    if(!ok)throw new InvalidDataException("未通过发布签名或文件完整性检查，已停止。");
  }
  public static string Digest(byte[] data){
    using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(data)).Replace("-","").ToLowerInvariant();
  }
  internal static void VerifySignature(byte[] data,byte[] signature){
    var sig=Convert.FromBase64String(Encoding.ASCII.GetString(signature));
    using(var key=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("publisher.xml")))
    using(var rsa=new RSACryptoServiceProvider(new CspParameters(24))){
      rsa.PersistKeyInCsp=false;
      rsa.FromXmlString(key.ReadToEnd());
      Check(rsa.VerifyData(data,"SHA256",sig));
    }
  }
  public Release(byte[] source){
    Zip=source;
    var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    int budget=16*MB;
    using(var zip=new ZipArchive(new MemoryStream(source),ZipArchiveMode.Read)){
      Check(zip.Entries.Count<=512);
      foreach(var item in zip.Entries){
        Check(item.FullName.StartsWith(Prefix,StringComparison.Ordinal));
        if(item.FullName==Prefix)continue;
        var dir=item.FullName.EndsWith("/");
        string name=item.FullName.Substring(Prefix.Length);
        if(dir)name=name.Substring(0,name.Length-1);
        Check(name.Length<=180&&names.Add(name)&&((item.ExternalAttributes>>16)&0xf000)!=0xa000);
        foreach(string part in name.Split('/')){
          Check(Regex.IsMatch(part,@"\A[a-zA-Z0-9_.-]+\z")&&!part.EndsWith(".")&&
            !Regex.IsMatch(part,@"(?i)^(con|prn|nul|aux|com\d|lpt\d)(\.|$)"));
        }
        if(dir){Check(item.Length==0);continue;}
        using(var stream=item.Open())files.Add(name,Read(stream,Math.Min(2*MB,budget)));
        budget-=files[name].Length;
      }
    }
    Check(files.ContainsKey(Manifest)&&files.ContainsKey(Signature));
    var data=files[Manifest];
    VerifySignature(data,files[Signature]);
    var lines=Encoding.ASCII.GetString(data).TrimEnd('\n').Split('\n');
    var header=Regex.Match(lines[0],@"\ALAN-Agent-Source-v1 (\d+\.\d+\.\d+)\z");
    Check(header.Success);
    Version=Version.Parse(header.Groups[1].Value);
    var remaining=new HashSet<string>(files.Keys,StringComparer.Ordinal);
    remaining.Remove(Manifest);remaining.Remove(Signature);
    for(int i=1;i<lines.Length;i++){
      string row=lines[i];
      Check(row.Length>66&&row.Substring(64,2)=="  ");
      string name=row.Substring(66);
      Check(remaining.Remove(name)&&Digest(files[name])==row.Substring(0,64));
    }
    Check(remaining.Count==0&&files.ContainsKey("scripts/build.ps1")&&files.ContainsKey("package.json"));
    var pkg=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(files["package.json"]));
    Check((string)pkg["version"]==Version.ToString());
  }
#if PREVIEW
  public string ManifestDigest {get{return Digest(files[Manifest]);}}
  public byte[] Build(){
    string root=Path.GetFullPath(Path.Combine(Path.GetTempPath(),"LAN-Agent-"+Guid.NewGuid().ToString("N")));
    if(Directory.Exists(root))throw new IOException("临时目录冲突。");
    Directory.CreateDirectory(root);
    try{
      foreach(var f in files){
        string target=Path.GetFullPath(Path.Combine(root,f.Key));
        Check(target.StartsWith(root+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase));
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        using(var stream=File.Open(target,FileMode.CreateNew,FileAccess.Write))stream.Write(f.Value,0,f.Value.Length);
      }
      string ps=Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
      var start=new ProcessStartInfo(ps,@"-NoProfile -NonInteractive -File .\scripts\build.ps1"){
        WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden
      };
      using(var p=Process.Start(start)){
        if(!p.WaitForExit(120000)){p.Kill();p.WaitForExit();throw new IOException("新版构建超时，已保留当前版本。");}
        if(p.ExitCode!=0)throw new IOException("新版构建失败，请检查 Windows PowerShell 和 .NET Framework。");
      }
      string exe=Path.Combine(root,"dist","LAN-Agent.exe");
      Check(AssemblyName.GetAssemblyName(exe).Version.ToString(3)==Version.ToString());
      return File.ReadAllBytes(exe);
    }finally{
      if(Path.GetFileName(root).StartsWith("LAN-Agent-")&&Path.GetDirectoryName(root)==Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar))
        try{Directory.Delete(root,true);}catch(IOException){}catch(UnauthorizedAccessException){}
    }
  }
#endif
 }
 internal partial class Shell {
  bool updating;
  void SetupUpdate(){
    Action("Update",()=>GetRelease(true));
    Action("SourceZip",()=>GetRelease(false));
  }
  async Task GetRelease(bool install){
    if(!ready||updating||refreshing||reconnecting||busy>1||downloading||preparing||sending||active||approval!="")
      throw new Exception("请等待当前操作完成。");
    if(install&&(receiving||locked||Field("Draft").Text.Length>0||chosen.Count>0||drafts.Count>0))
      throw new Exception("更新会重启窗口，请先停止接收、完成当前任务并保存草稿。");
    updating=true;
    if(install){poll.Stop();Enable("Rail",false);Enable("Body",false);}
    Label("UpdateLabel").Text="正在检查…";
    Note(install?"正在从 GitHub 下载 Windows 程序并验证发布签名…":"正在下载并验证完整源码…");
    try{
      if(!install){
        var release=await Task.Run(()=>Release.Fetch());
        var save=new Microsoft.Win32.SaveFileDialog{Title="保存 LAN Agent 完整源码",Filter="ZIP 压缩包|*.zip",FileName="LAN-Agent-"+release.Version+"-source.zip",DefaultExt=".zip",OverwritePrompt=false};
        if(save.ShowDialog(win)!=true){Note("已取消保存源码。");return;}
        if(File.Exists(save.FileName))throw new IOException("该文件已存在，请选择其他名称。");
        using(var f=File.Open(save.FileName,FileMode.CreateNew,FileAccess.Write))f.Write(release.Zip,0,release.Zip.Length);
        Note("源码已验证并保存  ·  "+save.FileName);
        return;
      }
      var binary=await Task.Run(()=>WindowsRelease.Fetch());
      if(!binary.IsUpgrade(Release.Current)){
        Note("已是最新版本  ·  "+Release.Current+"  ·  发布签名验证通过。");return;
      }
      Label("UpdateLabel").Text="正在更新…";
      Note("已验证 "+binary.Version+"，正在备份当前版本，随后将自动重新打开。");
      await api.Call("queueUpdate",new{image=Convert.ToBase64String(binary.Image),sha256=binary.Digest});
      closing=true;win.Close();
    }finally{
      updating=false;
      if(!closing){
        Label("UpdateLabel").Text="一键更新";
        if(install){Enable("Rail",true);Enable("Body",true);poll.Start();}
      }
    }
  }
 }
}
