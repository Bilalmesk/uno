using WixToolset.BootstrapperApplicationApi;

namespace UnoSetup
{
    internal static class Program
    {
        private static int Main()
        {
            ManagedBootstrapperApplication.Run(new UnoBootstrapper());
            return 0;
        }
    }
}
