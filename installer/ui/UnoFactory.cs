using WixToolset.BootstrapperApplicationApi;

[assembly: BootstrapperApplicationFactory(typeof(UnoSetup.UnoFactory))]

namespace UnoSetup
{
    /// <summary>
    /// How the setup engine finds the window's program. The engine loads this
    /// assembly, asks this factory for the application, and the application
    /// draws the window.
    /// </summary>
    public class UnoFactory : BaseBootstrapperApplicationFactory
    {
        protected override IBootstrapperApplication Create(IEngine engine, IBootstrapperCommand command)
        {
            return new UnoBootstrapper();
        }
    }
}
