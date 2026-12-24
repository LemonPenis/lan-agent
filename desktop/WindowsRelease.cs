using System;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

namespace Lan {
 // A single ZIP snapshots the executable and its detached publisher signature.
 // Never extract GitHub paths or feed the updater a URL selected by a peer.
 internal sealed class WindowsRelease {
  const string Url="https://codeload.github.com/LemonPenis/lan-agent/zip/refs/heads/windows-x64";
  const string Prefix="lan-agent-windows-x64/",Program="LAN-Agent.exe",Manifest="windows.txt",Signature="windows.sig";
  const int MaxImage=12*1024*1024,MaxZip=MaxImage+65536;
  public readonly Version Version;
  public readonly byte[] Image;
  public readonly string Digest,SourceDigest;
  public static WindowsRelease Fetch(){return new WindowsRelease(Release.Download(Url,MaxZip));}
  public bool IsUpgrade(Version current){return Version>current;}
  static byte[] Read(ZipArchiveEntry item,int limit){
    Release.Check(item.Length>0&&item.Length<=limit);
    using(var stream=item.Open()){
      var data=Release.Read(stream,limit);
      Release.Check(data.Length==item.Length);
      return data;
    }
  }
  internal WindowsRelease(byte[] bytes){
    Release.Check(bytes.Length<=MaxZip);
    using(var zip=new ZipArchive(new MemoryStream(bytes),ZipArchiveMode.Read)){
      var names=new HashSet<string>(StringComparer.Ordinal){Prefix,Prefix+Program,Prefix+Manifest,Prefix+Signature};
      Release.Check(zip.Entries.Count==3||zip.Entries.Count==4);
      foreach(var item in zip.Entries){
        Release.Check(names.Remove(item.FullName)&&((item.ExternalAttributes>>16)&0xf000)!=0xa000);
        if(item.FullName==Prefix)Release.Check(item.Length==0);
      }
      names.Remove(Prefix);
      Release.Check(names.Count==0);
      var data=Read(zip.GetEntry(Prefix+Manifest),1024);
      Release.VerifySignature(data,Read(zip.GetEntry(Prefix+Signature),1024));
      var match=Regex.Match(Encoding.ASCII.GetString(data),
        @"\ALAN-Agent-Windows-x64-v1 ([0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5})\n([0-9a-f]{64})  ([1-9][0-9]{0,7})  LAN-Agent\.exe\n([0-9a-f]{64})  updates/release\.txt\n\z");
      Release.Check(match.Success);
      Version=Version.Parse(match.Groups[1].Value);
      Digest=match.Groups[2].Value;
      SourceDigest=match.Groups[4].Value;
      var entry=zip.GetEntry(Prefix+Program);
      Release.Check(entry.Length==Int32.Parse(match.Groups[3].Value));
      Image=Read(entry,MaxImage);
      Release.Check(Release.Digest(Image)==Digest);
      // Inspect metadata only, after checking both the signature and the bytes.
      var assembly=Assembly.ReflectionOnlyLoad(Image).GetName();
      Release.Check(assembly.Name=="LAN-Agent"&&assembly.Version.ToString()==Version+".0"&&
                    assembly.ProcessorArchitecture==ProcessorArchitecture.Amd64);
    }
  }
#if PREVIEW
  static void Reject(byte[] zip){
    try{new WindowsRelease(zip);}
    catch(InvalidDataException){return;}
    catch(System.Security.Cryptography.CryptographicException){return;}
    throw new Exception("Accepted an invalid Windows package");
  }
  public static void SelfTest(byte[] bytes,Release source){
    var release=new WindowsRelease(bytes);
    release.VerifySource(source);
    Release.Check(!release.IsUpgrade(release.Version)&&!release.IsUpgrade(new Version(65535,0,0))&&release.IsUpgrade(new Version(0,0,0)));
    Reject(new byte[0]);
    foreach(string edit in new[]{Manifest,Signature,Program,"duplicate","unexpected","missing"}){
      using(var output=new MemoryStream()){
        using(var writer=new ZipArchive(output,ZipArchiveMode.Create,true))
        using(var reader=new ZipArchive(new MemoryStream(bytes),ZipArchiveMode.Read)){
          foreach(string name in new[]{Manifest,Signature,Program}){
            if(edit=="missing"&&name==Signature)continue;
            byte[] data=Read(reader.GetEntry(Prefix+name),MaxImage);
            if(edit==name)data[0]=(byte)(data[0]=='Z'?'Y':'Z');
            using(var stream=writer.CreateEntry(Prefix+name).Open())stream.Write(data,0,data.Length);
          }
          if(edit=="duplicate")writer.CreateEntry(Prefix+Program);
          if(edit=="unexpected")writer.CreateEntry(Prefix+"../unexpected.exe");
        }
        Reject(output.ToArray());
      }
    }
    Console.WriteLine("PASS: Windows package signature, integrity, file list and upgrade checks");
  }
  public void VerifySource(Release source){
    Release.Check(Version==source.Version&&SourceDigest==source.ManifestDigest);
    Console.WriteLine("Verified Windows x64 "+Version+" / source matched / bytes: "+Image.Length+" / SHA256: "+Digest);
  }
#endif
 }
}
