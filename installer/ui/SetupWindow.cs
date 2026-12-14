using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace UnoSetup
{
    /// <summary>
    /// The setup window. It is only a front: the work happens in the chain
    /// behind it, so a window that cannot be drawn never stops an install.
    /// </summary>
    public class SetupWindow : Window
    {
        private readonly TextBlock heading;
        private readonly TextBlock body;
        private readonly ProgressBar bar;
        private readonly Button main;

        public event EventHandler InstallRequested;
        public event EventHandler UninstallRequested;

        public SetupWindow()
        {
            this.Title = "Uno Setup";
            this.Width = 520;
            this.Height = 380;
            this.WindowStartupLocation = WindowStartupLocation.CenterScreen;
            this.ResizeMode = ResizeMode.NoResize;
            this.Background = Brush("#0F1115");
            this.Foreground = Brush("#E9ECF2");

            var root = new Grid { Margin = new Thickness(34) };
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            var head = new StackPanel { Orientation = Orientation.Horizontal };
            var mark = new Border
            {
                Width = 52,
                Height = 52,
                CornerRadius = new CornerRadius(16),
                Background = new ImageBrush(new BitmapImage(new Uri("pack://application:,,,/mark.png")))
                {
                    Stretch = Stretch.UniformToFill
                }
            };
            var titles = new StackPanel { Margin = new Thickness(16, 2, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            titles.Children.Add(new TextBlock
            {
                Text = "Uno",
                FontSize = 24,
                FontWeight = FontWeights.SemiBold,
                Foreground = Brush("#F4F6FB")
            });
            titles.Children.Add(new TextBlock
            {
                Text = "an unofficial Telegram client",
                FontSize = 13,
                Foreground = Brush("#8D94A6")
            });
            head.Children.Add(mark);
            head.Children.Add(titles);
            Grid.SetRow(head, 0);
            root.Children.Add(head);

            this.heading = new TextBlock
            {
                Text = "Ready to install",
                FontSize = 19,
                FontWeight = FontWeights.SemiBold,
                Margin = new Thickness(0, 34, 0, 8),
                Foreground = Brush("#F4F6FB")
            };
            Grid.SetRow(this.heading, 1);
            root.Children.Add(this.heading);

            this.body = new TextBlock
            {
                Text = "Uno installs for you only. It takes a moment and leaves everything else on this PC alone.",
                FontSize = 13,
                TextWrapping = TextWrapping.Wrap,
                Foreground = Brush("#9BA3B7")
            };
            Grid.SetRow(this.body, 2);
            root.Children.Add(this.body);

            this.bar = new ProgressBar
            {
                Height = 6,
                Minimum = 0,
                Maximum = 100,
                Value = 0,
                Margin = new Thickness(0, 22, 0, 0),
                Foreground = Brush("#7B83FF"),
                Background = Brush("#1C2030"),
                BorderThickness = new Thickness(0),
                Visibility = Visibility.Collapsed
            };
            var bottom = new StackPanel();
            bottom.Children.Add(this.bar);

            this.main = new Button
            {
                Content = "Install",
                Width = 132,
                Height = 40,
                Margin = new Thickness(0, 18, 0, 0),
                HorizontalAlignment = HorizontalAlignment.Right,
                Background = Brush("#5B6BFF"),
                Foreground = Brushes.White,
                BorderThickness = new Thickness(0),
                FontSize = 14,
                FontWeight = FontWeights.SemiBold,
                Cursor = System.Windows.Input.Cursors.Hand
            };
            this.main.Click += (s, e) => this.RequestInstall();
            bottom.Children.Add(this.main);
            Grid.SetRow(bottom, 3);
            root.Children.Add(bottom);

            this.Content = root;
        }

        private bool uninstallMode;

        public void SetInstalled()
        {
            this.uninstallMode = true;
            this.heading.Text = "Uno is installed";
            this.body.Text = "You can remove it here. Your chats and settings stay where they are.";
            this.main.Content = "Uninstall";
        }

        public void SetStatus(string text)
        {
            this.heading.Text = text;
        }

        public void SetBody(string text)
        {
            this.body.Text = text;
        }

        public void SetProgress(int percent)
        {
            this.bar.Visibility = Visibility.Visible;
            this.bar.Value = percent < 0 ? 0 : (percent > 100 ? 100 : percent);
        }

        public void SetDone(string text)
        {
            this.bar.Value = 100;
            this.heading.Text = text;
            this.main.Content = "Close";
            this.main.IsEnabled = true;
        }

        public IntPtr Handle()
        {
            return new WindowInteropHelper(this).Handle;
        }

        private void RequestInstall()
        {
            if (this.uninstallMode || this.main.Content as string == "Close")
            {
                if (this.main.Content as string == "Close")
                {
                    this.Close();
                    return;
                }

                this.main.IsEnabled = false;
                this.SetStatus("Removing Uno");
                this.UninstallRequested?.Invoke(this, EventArgs.Empty);
                return;
            }

            this.main.IsEnabled = false;
            this.SetStatus("Installing Uno");
            this.InstallRequested?.Invoke(this, EventArgs.Empty);
        }

        private static SolidColorBrush Brush(string hex)
        {
            var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(hex));
            brush.Freeze();
            return brush;
        }
    }
}
