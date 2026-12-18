; Removes the browser connection when the app is really uninstalled, not when
; an update replaces it.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.securevault.bridge"
    DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.securevault.bridge"
    DeleteRegKey HKCU "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\com.securevault.bridge"
    DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.securevault.bridge"
    DeleteRegKey HKCU "Software\Mozilla\NativeMessagingHosts\com.securevault.bridge"
  ${endIf}
!macroend
