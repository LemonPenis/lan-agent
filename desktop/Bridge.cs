using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Reflection;
using System.Diagnostics;
using System.Collections.Generic;
using System.Dynamic;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using System.Windows.Threading;

namespace Lan {
  // The interface and its worker use private anonymous pipes, never a local web listener.
  internal sealed class Bridge : IDisposable {
    readonly JavaScriptSerializer json=new JavaScriptSerializer{ MaxJsonLength=64000000 };
    readonly Dictionary<int,TaskCompletionSource<dynamic>> pending=new Dictionary<int,TaskCompletionSource<dynamic>>();
    readonly Dispatcher ui;
    readonly Process worker;
    readonly StreamWriter input;
    int seq;
    bool closing;
    public event Action<string,dynamic> Notice;
    static string Unpack() {
      var asm=Assembly.GetExecutingAssembly();
      string dir=Path.Combine(
#if PREVIEW
        Path.GetTempPath(),
#else
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
#endif
        "LANAgent","desktop",asm.ManifestModule.ModuleVersionId.ToString("N"));
      if(!File.Exists(Path.Combine(dir,".ready"))){
        Directory.CreateDirectory(dir);
        using(var src=asm.GetManifestResourceStream("payload.zip"))
        using(var zip=new ZipArchive(src,ZipArchiveMode.Read)){
          foreach(var entry in zip.Entries){
            string path=Path.GetFullPath(Path.Combine(dir,entry.FullName));
            if(!path.StartsWith(dir+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new IOException();
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            using(var f=File.Create(path))using(var s=entry.Open())s.CopyTo(f);
          }
        }
        File.WriteAllText(Path.Combine(dir,".ready"),"0.7.2");
      }
      return dir;
    }
    static string Node(){
      var candidates=new List<string>{
        Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location),"runtime","node24"),
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)+@"\nodejs"};
      candidates.AddRange((Environment.GetEnvironmentVariable("PATH")??"").Split(';'));
      foreach(string s in candidates){
        string name=s.Trim().Trim('"');
        if(!Path.IsPathRooted(name))continue;
        var p=Path.Combine(name,"node.exe");
        if(File.Exists(p)&&FileVersionInfo.GetVersionInfo(p).FileMajorPart>=24)return p;
      }
      throw new Exception("请完整解压 Windows 便携包，保留 runtime 文件夹，或安装 Node.js 24 及以上版本，再重新打开 LAN Agent。");
    }
    public Bridge(Dispatcher dispatcher){
      ui=dispatcher;
      var si=new ProcessStartInfo(Node(),"--disable-warning=ExperimentalWarning src/desktop.mjs"){
        WorkingDirectory=Unpack(), UseShellExecute=false, CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,
        RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
        StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8
      };
#if PREVIEW
      string tmp=Path.Combine(si.WorkingDirectory,"test-profile");
      Directory.CreateDirectory(tmp);
      si.EnvironmentVariables["USERPROFILE"]=si.EnvironmentVariables["HOME"]=tmp;
#endif
      si.EnvironmentVariables["LAN_AGENT_UI"]=Assembly.GetExecutingAssembly().Location;
      worker=new Process{StartInfo=si,EnableRaisingEvents=true};
      worker.OutputDataReceived+=(s,e)=>{if(e.Data!=null)ui.BeginInvoke(new Action(()=>Receive(e.Data)));};
      worker.ErrorDataReceived+=(s,e)=>{};
      worker.Exited+=(s,e)=>ui.BeginInvoke(new Action(()=>{
        if(closing)return;
        const string error="本地组件未运行。请检查 Node.js 24 或更高版本是否可用，然后重新打开。";
        var callbacks=new List<TaskCompletionSource<dynamic>>(pending.Values);
        pending.Clear();
        foreach(var p in callbacks)p.TrySetException(new IOException(error));
        if(Notice!=null)Notice("exit",error);
      }));
      worker.Start();
      input=new StreamWriter(worker.StandardInput.BaseStream,new UTF8Encoding(false)){AutoFlush=true};
      worker.BeginOutputReadLine();worker.BeginErrorReadLine();
    }
    static object Expand(object v){
      var dict=v as Dictionary<string,object>;
      if(dict!=null){
        IDictionary<string,object> result=new ExpandoObject();
        foreach(var kv in dict)result[kv.Key]=Expand(kv.Value);
        return result;
      }
      var arr=v as object[];
      if(arr!=null)return Array.ConvertAll(arr,Expand);
      return v;
    }
    void Receive(string line){
      if(closing)return;
      var obj=json.DeserializeObject(line) as Dictionary<string,object>;
      if(obj==null)return;
      if(obj.ContainsKey("event")){
        if(Notice!=null)Notice((string)obj["event"],Expand(obj["data"]));
        return;
      }
      TaskCompletionSource<dynamic> t;
      if(!obj.ContainsKey("id")||!pending.TryGetValue((int)obj["id"],out t))return;
      pending.Remove((int)obj["id"]);
      if(obj.ContainsKey("error")) t.TrySetException(new Exception((string)obj["error"]));
      else t.TrySetResult(Expand(obj["data"]));
    }
    public Task<dynamic> Call(string op,object args=null){
      if(closing||worker.HasExited)throw new Exception("连接已关闭，请重新启动 LAN Agent。");
      int id=++seq;
      var t=new TaskCompletionSource<dynamic>();
      pending.Add(id,t);
      try{input.WriteLine(json.Serialize(new{id,op,args=args??new object()}));}
      catch{pending.Remove(id);throw;}
      return t.Task;
    }
    public void Dispose(){
      closing=true;
      try{input.Close();}catch{}
      worker.Dispose();
    }
  }
}
