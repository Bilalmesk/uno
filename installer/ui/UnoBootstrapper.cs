using System;
using WixToolset.Mba.Core;

namespace UnoSetup
{
    /// <summary>
    /// The setup window's other half. The chain underneath does the work, so
    /// the window is a front: if it cannot be drawn, the same install runs
    /// with no window rather than leaving the person with nothing.
    /// </summary>
    public class UnoBootstrapper : BootstrapperApplication
    {
        public UnoBootstrapper(IEngine engine)
            : base(engine)
        {
        }

        private SetupWindow window;
        private bool headless;
        private bool installed;
        private LaunchAction action = LaunchAction.Install;

        protected override void Run()
        {
            // A silent run (/quiet, and anything Windows starts for us) must
            // not put a window on screen. The bootstrapper hands its own
            // arguments through to this process, so they are read directly:
            // the managed API here has no command object of its own.
            foreach (var arg in Environment.GetCommandLineArgs())
            {
                var a = arg.ToLowerInvariant().TrimStart('-', '/');
                if (a == "quiet" || a == "silent" || a == "passive" || a == "qn")
                {
                    this.headless = true;
                }
            }

            if (!this.headless)
            {
                try
                {
                    this.window = new SetupWindow();
                    this.window.InstallRequested += (s, e) => this.Start(LaunchAction.Install);
                    this.window.UninstallRequested += (s, e) => this.Start(LaunchAction.Uninstall);
                    this.window.Closed += (s, e) => this.engine.Quit(0);
                    this.window.Loaded += (s, e) => this.engine.Detect();
                    this.window.Show();
                    return;
                }
                catch (Exception e)
                {
                    // Fail open, loudly: the install still happens.
                    this.headless = true;
                    try { this.engine.Log(LogLevel.Error, "setup window could not be drawn, installing without it: " + e); } catch { }
                }
            }

            this.engine.Detect();
        }

        protected override void OnDetectPackageComplete(DetectPackageCompleteEventArgs args)
        {
            base.OnDetectPackageComplete(args);

            if (args.State == PackageState.Present)
            {
                this.installed = true;
            }
        }

        protected override void OnDetectComplete(DetectCompleteEventArgs args)
        {
            base.OnDetectComplete(args);

            if (this.headless)
            {
                this.Start(this.installed ? LaunchAction.Uninstall : LaunchAction.Install);
                return;
            }

            if (this.installed)
            {
                this.window.SetInstalled();
            }
        }

        protected override void OnPlanComplete(PlanCompleteEventArgs args)
        {
            base.OnPlanComplete(args);

            if (args.Status < 0)
            {
                this.Fail("The plan could not be made", args.Status);
                return;
            }

            this.engine.Apply(this.headless ? IntPtr.Zero : this.window.Handle());
        }

        protected override void OnProgress(ProgressEventArgs args)
        {
            base.OnProgress(args);

            if (!this.headless)
            {
                this.window.SetProgress(args.OverallPercentage);
            }
        }

        protected override void OnApplyComplete(ApplyCompleteEventArgs args)
        {
            base.OnApplyComplete(args);

            var ok = args.Status >= 0;
            if (!this.headless)
            {
                if (ok)
                {
                    this.window.SetDone(this.action == LaunchAction.Uninstall ? "Uno has been removed" : "Uno is installed");
                }
                else
                {
                    this.Fail("The install did not finish", args.Status);
                }

                return;
            }

            this.engine.Quit(ok ? 0 : args.Status);
        }

        protected override void OnError(ErrorEventArgs args)
        {
            base.OnError(args);

            try { this.engine.Log(LogLevel.Error, args.ErrorMessage); } catch { }

            if (!this.headless)
            {
                this.window.SetBody(args.ErrorMessage);
            }
        }

        private void Start(LaunchAction what)
        {
            this.action = what;
            this.engine.Plan(what);
        }

        private void Fail(string text, int status)
        {
            if (this.headless)
            {
                this.engine.Quit(status);
                return;
            }

            this.window.SetDone(text);
            this.window.SetBody("Nothing was changed. The details are in the setup log.");
        }
    }
}
