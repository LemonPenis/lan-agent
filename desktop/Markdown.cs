using System;
using System.Linq;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Documents;
using System.Windows.Controls;
using System.Text.RegularExpressions;

namespace Lan {
 internal partial class Shell {
  static readonly Regex spans=new Regex(@"(\x60[^\x60\r\n]+\x60|\*\*[^*\n]+\*\*|~~[^~\n]+~~|(?<!\*)\*[^*\n]+\*|!?\[[^\]\n]{1,400}\]\([^)\n]{1,1024}\))",RegexOptions.None,TimeSpan.FromMilliseconds(90));
  static readonly Regex linespec=new Regex(@"^(\s*)(#{1,6}\s+|[-*+]\s+|\d{1,5}[.)]\s+|>\s?)(.*)$");
  static readonly Regex divider=new Regex(@"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$",RegexOptions.None,TimeSpan.FromMilliseconds(80));
  static readonly FontFamily Mono=new FontFamily("Cascadia Mono, Consolas, Segoe UI Emoji, Microsoft YaHei UI");
  Button CopyAction(string value,bool dark){
    var b=new Button{Style=(Style)win.Resources["Quiet"],Content="复制",FontSize=12,ToolTip=dark?"复制代码":"复制原始 Markdown",Foreground=ColorOf(dark?"#D5E2EC":"#6D828D")};
    b.Click+=async(s,e)=>{
      try{Clipboard.SetText(value);b.Content="已复制";await System.Threading.Tasks.Task.Delay(1300);b.Content="复制";}
      catch{Note("剪贴板正忙，请稍后重试。",true);}
    };
    return b;
  }
  static void InlineText(Paragraph paragraph,string s,ref int budget){
    int last=0;
    foreach(Match m in spans.Matches(s)){
      if(m.Index>last)ColorEmoji.Append(paragraph.Inlines,s.Substring(last,m.Index-last),ref budget);
      string t=m.Value;
      if(t[0]==96)paragraph.Inlines.Add(new Run(t.Substring(1,t.Length-2)){Background=ColorOf("#EDF3F5"),Foreground=ColorOf("#075E58"),FontFamily=Mono,FontSize=14});
      else{
        Span span;
        string value;
        if(t.StartsWith("**")){span=new Bold();value=t.Substring(2,t.Length-4);}
        else if(t[0]=='*'){span=new Italic();value=t.Substring(1,t.Length-2);}
        else if(t[0]=='~'){span=new Span{TextDecorations=TextDecorations.Strikethrough};value=t.Substring(2,t.Length-4);}
        else{
          // Always inert. Even a Markdown image cannot trigger a URL or file read.
          int i=t.IndexOf('[')+1,j=t.IndexOf("](");
          span=new Span{Foreground=ColorOf("#067A70"),TextDecorations=TextDecorations.Underline,ToolTip=t.Substring(j+2,t.Length-j-3)};
          value=t.Substring(i,j-i);
        }
        ColorEmoji.Append(span.Inlines,value,ref budget);
        paragraph.Inlines.Add(span);
      }
      last=m.Index+m.Length;
    }
    if(last<s.Length)ColorEmoji.Append(paragraph.Inlines,s.Substring(last),ref budget);
  }
  static Paragraph Para(string s,ref int budget){
    var p=new Paragraph{Margin=new Thickness(0,0,0,6),LineHeight=25};
    InlineText(p,s,ref budget);return p;
  }
  Section CodeBlock(string lang,string code){
    var section=new Section{Background=ColorOf("#192C3B"),Padding=new Thickness(12,4,12,10),Margin=new Thickness(0,5,0,12)};
    var cap=new DockPanel();
    var copy=CopyAction(code,true);DockPanel.SetDock(copy,Dock.Right);cap.Children.Add(copy);
    var label=Text(String.IsNullOrEmpty(lang)?"代码":lang,12,"#AED6D1");label.VerticalAlignment=VerticalAlignment.Center;
    cap.Children.Add(label);
    section.Blocks.Add(new BlockUIContainer(cap){Margin=new Thickness(0)});
    section.Blocks.Add(new Paragraph(new Run(code)){FontFamily=Mono,FontSize=13,Foreground=ColorOf("#E2F1F7"),LineHeight=21,Margin=new Thickness(0,4,0,0)});
    return section;
  }
  static string[] Cells(string s){return s.Trim().Trim('|').Split('|').Select(x=>x.Trim()).ToArray();}
  static Table GridTable(string[] lines,ref int i,ref int budget){
    var headers=Cells(lines[i]);
    var table=new Table{CellSpacing=1,Background=ColorOf("#DDE9EA"),Margin=new Thickness(0,6,0,12),FontSize=13};
    var rows=new TableRowGroup();table.RowGroups.Add(rows);
    for(int c=0;c<headers.Length;c++)table.Columns.Add(new TableColumn());
    for(int n=0;n<150;n++){
      if(n>0&&(i+1>=lines.Length||!lines[i+1].Contains("|")))break;
      var cells=n==0?headers:Cells(lines[++i]);
      var row=new TableRow{Background=ColorOf(n==0?"#E9F4F2":n%2==0?"#F7FAFB":"#FFFFFF"),FontWeight=n==0?FontWeights.SemiBold:FontWeights.Normal};
      for(int c=0;c<headers.Length;c++){
        var p=Para(c<cells.Length?cells[c]:"",ref budget);p.Margin=new Thickness(0);p.LineHeight=21;
        row.Cells.Add(new TableCell(p){Padding=new Thickness(8,5,8,5)});
      }
      rows.Rows.Add(row);if(n==0)i++;
    }
    return table;
  }
  FrameworkElement Markdown(string source){
    try{
      if(source.Length>100000)throw new FormatException();
      string[] lines=source.Replace("\r","").Split('\n');
      if(lines.Length>1800)throw new FormatException();
      var doc=new FlowDocument{FontFamily=win.FontFamily,FontSize=15,Foreground=ColorOf("#203744"),PagePadding=new Thickness(0),TextAlignment=TextAlignment.Left};
      int budget=256;
      for(int i=0;i<lines.Length;i++){
        var line=lines[i];string trim=line.Trim();
        if(trim.Length==0)continue;
        if(trim.StartsWith("\x60\x60\x60")||trim.StartsWith("~~~")){
          string fence=trim.Substring(0,3);
          int start=i+1;while(++i<lines.Length&&!lines[i].TrimStart().StartsWith(fence)){}
          doc.Blocks.Add(CodeBlock(trim.Substring(3).Trim(),String.Join("\n",lines,start,i-start)));continue;
        }
        if(trim=="---"||trim=="***"||trim=="___"){
          doc.Blocks.Add(new BlockUIContainer(new Border{Height=1,Background=ColorOf("#DDE8EA")}){Margin=new Thickness(0,8,0,14)});continue;
        }
        if(i+1<lines.Length&&line.Contains("|")&&Cells(line).Length<=12&&divider.IsMatch(lines[i+1])){
          doc.Blocks.Add(GridTable(lines,ref i,ref budget));continue;
        }
        var m=linespec.Match(line);var tag=m.Groups[2].Value.Trim();
        string value=m.Success?m.Groups[3].Value:line;
        bool task=(tag=="-"||tag=="+"||tag=="*")&&value.Length>=4&&value[0]=='['&&
          value[2]==']'&&Char.IsWhiteSpace(value[3])&&" xX".Contains(value[1]);
        bool done=task&&value[1]!=' ';
        var p=Para(task?value.Substring(4):value,ref budget);
        if(tag.StartsWith("#")){
          p.FontWeight=FontWeights.Bold;p.FontSize=tag.Length==1?22:tag.Length==2?19:16;p.LineHeight=p.FontSize+9;
          p.Margin=new Thickness(0,i>0?12:0,0,8);
        }else if(tag==">"){
          p.Background=ColorOf("#F2F7F7");p.Foreground=ColorOf("#466670");p.BorderBrush=ColorOf("#71B4A9");
          p.BorderThickness=new Thickness(3,0,0,0);p.Padding=new Thickness(12,6,10,6);
        }else if(tag.Length>0){
          string bullet=task?(done?"☑":"☐"):Char.IsDigit(tag[0])?tag:"●";
          var prefix=new Run(bullet+"   "){Foreground=ColorOf("#148579"),FontSize=bullet=="●"?10:14,FontWeight=FontWeights.SemiBold};
          if(task){prefix.FontFamily=new FontFamily("Segoe UI Symbol");prefix.FontSize=16;prefix.Foreground=ColorOf(done?"#148579":"#82989F");}
          if(p.Inlines.FirstInline==null)p.Inlines.Add(prefix);else p.Inlines.InsertBefore(p.Inlines.FirstInline,prefix);
          int indent=task?27:bullet=="●"?19:bullet.Length*8+12;
          p.Margin=new Thickness(indent+3+Math.Min(8,m.Groups[1].Length)*6,0,0,4);p.TextIndent=-indent;
        }
        doc.Blocks.Add(p);
      }
      return ReadOnlyDocument(doc,budget<256);
    }catch(Exception){
      return new TextBox{IsReadOnly=true,Text=source,Background=Brushes.Transparent,BorderThickness=new Thickness(0),TextWrapping=TextWrapping.Wrap};
    }
  }
 }
}
