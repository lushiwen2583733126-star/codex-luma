using System;
using System.Drawing;
using System.Windows.Forms;
using System.Globalization;
using System.Linq;
using System.Collections.Generic;

// Native, read-only window. No browser engine, listening sockets or debug transport.
public sealed class UsageWindow : Form {
    public sealed class Part {
        public long? input,cached,uncached,output,reasoning,total;
        public int sessions;
        public double? hit;
    }
    public sealed class Day {public string date;public long? total;}
    public sealed class History {
        public Part day,week,all;
        public Day[] daily;
        public string error;
        public bool pending;
        public int missing;
        public long? undated;
    }
    public sealed class Space {
        public double? percent;
        public long? used,limit,remaining;
    }
    public sealed class Usage {
        public Part last,turn,sum;
        public Space context;
        public string notice;
        public long? ttft,at;
    }
    public sealed class Snapshot {
        public string model,error,status;
        public Usage usage;
        public long? total;
    }
    readonly Label quota,secondary,meta,model,context,notice,heading;
    readonly Button change;
    readonly Panel chart;
    History history;
    bool records;
    int scope;
    readonly Label[] cells=new Label[6];
    readonly Button[] tabs=new Button[3];
    readonly Panel meter,fill;
    readonly Color ink=Color.FromArgb(30,44,52),muted=Color.FromArgb(94,109,118),green=Color.FromArgb(0,116,92),blue=Color.FromArgb(43,79,155);
    readonly Color hair=Color.FromArgb(224,230,235);
    readonly Font normal=new Font("Microsoft YaHei UI",9F),small=new Font("Microsoft YaHei UI",8.25F),strong=new Font("Microsoft YaHei UI",9.5F,FontStyle.Bold);
    int selected;
    Snapshot latest;
    bool allowClose;
    public bool Dismissed;
    readonly string[] titles=new string[]{"最近请求","本轮","整段会话"};
    public UsageWindow(){
        AutoScaleMode=AutoScaleMode.None;
        FormBorderStyle=FormBorderStyle.FixedToolWindow;
        Text="Codex Luma   ·   独立统计";
        ShowInTaskbar=false;TopMost=true;
        StartPosition=FormStartPosition.Manual;
        BackColor=Color.White;Font=normal;
        ClientSize=new Size(358,443);
        var area=Screen.PrimaryScreen.WorkingArea;
        Location=new Point(Math.Max(area.Left,area.Right-Width-18),Math.Max(area.Top,area.Bottom-Height-18));
        AddText("账户额度",16,10,100,23,strong,ink,false);
        meta=AddText("",112,10,228,23,small,muted,true);
        quota=AddText("读取中",16,36,326,24,strong,green,false);
        secondary=AddText("",16,61,326,22,small,muted,false);
        Divider(91);
        heading=AddText("最近活动会话",16,101,119,22,strong,ink,false);
        model=AddText("",135,101,102,22,small,muted,true);
        change=new Button{Location=new Point(241,98),Size=new Size(101,28),Font=normal,ForeColor=green,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
        change.FlatAppearance.BorderColor=hair;
        change.Click+=(s,e)=>{
            records=!records;
            int bottom=Bottom;
            ClientSize=new Size(358,records?589:443);
            Top=Math.Max(Screen.FromControl(this).WorkingArea.Top,bottom-Height);
            PaintData();
        };
        Controls.Add(change);
        for(int i=0;i<3;i++){
            int k=i;
            var b=new Button{Location=new Point(16+i*110,131),Size=new Size(105,55),Font=strong,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand};
            b.Click+=(s,e)=>{if(records)scope=k;else selected=k;PaintData();};
            tabs[i]=b;Controls.Add(b);
        }
        string[] names={"输入 Token","缓存读取","新增输入","输出 Token","其中推理","合计 Token"};
        for(int i=0;i<6;i++){
            AddText(names[i],16,195+i*23,146,22,normal,muted,false);
            cells[i]=AddText("",164,195+i*23,178,22,normal,ink,true);
        }
        Divider(341);
        context=AddText("",16,350,326,23,normal,ink,false);
        meter=new Panel{Location=new Point(18,380),Size=new Size(322,5),BackColor=hair};
        fill=new Panel{Location=new Point(0,0),Size=new Size(0,5),BackColor=blue};
        meter.Controls.Add(fill);Controls.Add(meter);
        notice=AddText("",16,390,326,43,small,muted,false);
        chart=new Panel{Location=new Point(16,348),Size=new Size(326,181),Visible=false};
        chart.Paint+=DrawHistory;Controls.Add(chart);
        FormClosing+=(s,e)=>{if(!allowClose&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Dismissed=true;Hide();}};
        PaintData();
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    Label AddText(string value,int x,int y,int w,int h,Font font,Color color,bool right){
        var l=new Label{Text=value,Location=new Point(x,y),Size=new Size(w,h),Font=font,ForeColor=color,UseMnemonic=false,
            AutoEllipsis=true,TextAlign=right?ContentAlignment.MiddleRight:ContentAlignment.MiddleLeft};
        Controls.Add(l);return l;
    }
    void Divider(int y){Controls.Add(new Panel{Location=new Point(16,y),Size=new Size(326,1),BackColor=hair});}
    static string Format(long? n){return n.HasValue?n.Value.ToString("N0",CultureInfo.InvariantCulture):"—";}
    static string Rate(double? p){return p.HasValue?p.Value.ToString("0.#",CultureInfo.InvariantCulture)+"%":"—";}
    static string Local(long ms,string pattern){
        return new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime().ToString(pattern);
    }
    public void SetData(ComposerTray.Status data){
        var q=data==null?null:data.quota;
        var now=(DateTime.UtcNow.Ticks-621355968000000000L)/10000;
        var rows=new List<ComposerTray.WindowData>();
        if(q!=null&&q.windows!=null&&q.checkedAt.HasValue&&now-q.checkedAt.Value<300000)
            rows.AddRange(q.windows.Where(w=>!w.resetsAt.HasValue||w.resetsAt.Value*1000>now));
        meta.Text=q!=null&&q.checkedAt.HasValue?(q.reason==null?"更新 ":"缓存 ")+Local(q.checkedAt.Value,"HH:mm:ss"):"";
        var lines=rows.Select(w=>(w.minutes==10080?"每周":w.minutes==300?"5 小时":w.minutes+" 分钟")+"剩余 "+Rate(w.remaining)+
            (w.resetsAt.HasValue?"    "+Local(w.resetsAt.Value*1000,"MM/dd HH:mm")+" 重置":"")).ToArray();
        quota.Text=lines.Length>0?lines[0]:q==null?"等待读取额度":q.reason??"等待刷新";
        quota.ForeColor=rows.Count>0&&rows[0].remaining<=15?Color.Sienna:green;
        secondary.Text=q!=null&&q.blocked?"普通用量受限":q!=null&&q.reason!=null?q.reason:
            lines.Length>1?lines[1]:rows.Count==1?(rows[0].minutes==10080?"5 小时":"每周")+"额度未提供":"";
        latest=data==null?null:data.recent;
        history=q==null?null:q.history;
        PaintData();
    }
    static string Compact(Part p){
        if(p==null||!p.total.HasValue)return "—";
        double n=p.total.Value;
        return n>=100000000?(n/100000000).ToString("0.##")+" 亿":n>=10000?(n/10000).ToString("0.##")+" 万":Format(p.total);
    }
    void DrawHistory(object sender,PaintEventArgs e){
        var h=history;if(!records||h==null||h.error!=null)return;
        var g=e.Graphics;
        using(var bars=new SolidBrush(blue))
        using(var text=new SolidBrush(muted))
        using(var center=new StringFormat{Alignment=StringAlignment.Center}){
            g.DrawString("近 7 天 · 每日 Token",normal,text,0,0);
            if(h.daily==null||h.daily.Length!=7)return;
            double max=Math.Max(1,h.daily.Max(d=>d.total??0));
            for(int i=0;i<7;i++){
                var d=h.daily[i];int y=24+22*i;
                g.DrawString(d.date.Substring(5).Replace('-','/'),small,text,0,y);
                if(d.total.HasValue)g.FillRectangle(bars,48,y+4,Math.Max(2,(int)(159*d.total.Value/max)),8);
                g.DrawString(Format(d.total),small,text,269,y,center);
            }
        }
    }
    void PaintData(){
        var u=latest==null?null:latest.usage;
        var parts=u==null?new Part[3]:new Part[]{u.last,u.turn,u.sum};
        int active=records?scope:selected;
        if(records)parts=history==null?new Part[3]:new Part[]{history.day,history.week,history.all};
        var p=parts[active]??new Part();
        change.Text=records?"返回会话":"总消耗记录";
        heading.Text=records?"本机跨会话":"最近活动会话";
        model.Text=records?(p.sessions>0?p.sessions+" 个会话":""):latest==null?"":latest.model;
        string[] ranges={"今天","近 7 天","全部"};
        for(int i=0;i<3;i++){
            var b=tabs[i];bool on=i==active;
            b.Text=records?ranges[i]+"\n"+Compact(parts[i]):titles[i]+"\n"+Rate(parts[i]==null?null:parts[i].hit);
            b.FlatAppearance.BorderColor=on?blue:hair;b.ForeColor=on?blue:ink;
            b.BackColor=on?Color.FromArgb(237,243,255):Color.FromArgb(248,250,251);
        }
        long?[] counts={p.input,p.cached,p.uncached,p.output,p.reasoning,p.total};
        for(int i=0;i<6;i++)cells[i].Text=Format(counts[i]);
        meter.Visible=context.Visible=!records;chart.Visible=records;
        notice.Top=records?533:390;
        if(records){
            chart.Invalidate();
            notice.Text=history==null?"正在读取本机记录":history.error??(
                (history.pending?"补录中 · ":"")+(history.missing>0?"明细不完整 · ":"")+
                (p.sessions>0?"缓存命中 "+Rate(p.hit):"该范围暂无用量记录")+(history.undated>0?" · 未定日期仅计入全部":"")+
                "\n汇总本机各账户的记录，近 7 天含今天，按本地日期统计。");
            return;
        }
        var c=u==null?null:u.context;
        context.Text=c==null?"上下文暂无用量记录":"上下文  "+Rate(c.percent)+"     "+Format(c.used)+" / "+Format(c.limit);
        fill.Width=c==null?0:(int)Math.Round(Math.Min(100,c.percent??0)*meter.Width/100);
        fill.BackColor=c!=null&&c.percent>=80?Color.Sienna:blue;
        notice.Text=latest==null?"等待 Codex 的本地统计。":latest.error??(u==null?"此会话暂时没有用量明细。":
            u.notice??("命中率 = 缓存读取 ÷ 输入。上下文按最近请求估算。\n最近活动会话可能与正在查看的标签页不同。"));
    }
    public void Shutdown(){allowClose=true;Close();Dispose();normal.Dispose();small.Dispose();strong.Dispose();}
}
