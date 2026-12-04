const config = {
  appId: 'com.honeysworld.cbtportal',
  appName: "Honey's World CBT",
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1200,
      backgroundColor: '#0F172A',
      showSpinner: false
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_icon',
      iconColor: '#F59E0B'
    }
  }
};

export default config;
