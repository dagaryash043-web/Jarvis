# Synthetic form for Jarvis integration tests. It cannot type, focus other
# windows, open files, or submit data. It closes when the parent ends input.
$ErrorActionPreference='Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Windows.Forms;
public class JarvisTestForm : Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  public JarvisTestForm() {
    Text="Jarvis UI Automation fixture";
    ClientSize=new Size(280,165);
    StartPosition=FormStartPosition.Manual;
    Location=new Point(35,35);
    var input = new TextBox {Name="Note",AccessibleName="Note",Text="original value",Left=10,Top=8,Width=248};
    var secret = new TextBox {Name="DoNotRead",AccessibleName="Hidden test password",Text="synthetic secret",PasswordChar='*',Left=10,Top=39,Width=248};
    var apply = new Button {Name="Apply",Text="Apply note",Left=10,Top=72,Width=116};
    var changed = new Button {Name="Change",Text="Change caption",Left=130,Top=72,Width=130};
    var state = new Label {Name="Status",Text="Ready",Left=10,Top=110,Width=248};
    var check = new CheckBox {Name="EnabledBox",Text="Checkbox",Left=10,Top=134,Width=215};
    Controls.AddRange(new Control[] {input,secret,apply,changed,state,check});
    apply.Click += (sender,e)=>state.Text="Saved "+input.Text;
    changed.Click += (sender,e)=>apply.Text="Changed";
    var timer = new Timer { Interval=90000 };
    timer.Tick += (sender,e)=>Close();
    timer.Start();
    Shown += (sender,e)=>{Console.WriteLine("READY");Console.Out.Flush();};
  }
}
"@
[System.Windows.Forms.Application]::Run([JarvisTestForm]::new())
