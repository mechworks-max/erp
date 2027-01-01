package com.mechworks.app;

import android.content.Context;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.print.PageRange;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Prints an escaped financial snapshot in an isolated, offline WebView. */
@CapacitorPlugin(name = "VoucherPrinter")
public class VoucherPrinterPlugin extends Plugin {
    private WebView printView;
    private boolean launched;

    @PluginMethod
    public void print(PluginCall call) {
        String html = call.getString("html");
        String name = call.getString("name", "Payment voucher");
        if (html == null || html.length() > 200000) { call.reject("Invalid voucher document"); return; }
        getActivity().runOnUiThread(() -> {
            if (printView != null) { call.reject("A print job is already open. Finish or cancel it first."); return; }
            try {
                PrintManager manager = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                if (manager == null) { call.reject("Android print service is unavailable"); return; }
                launched = false;
                printView = new WebView(getActivity());
                printView.getSettings().setJavaScriptEnabled(false);
                printView.getSettings().setAllowFileAccess(false);
                printView.getSettings().setAllowContentAccess(false);
                printView.getSettings().setBlockNetworkLoads(true);
                printView.setWebViewClient(new WebViewClient() {
                    @Override public void onPageFinished(WebView view, String url) {
                        if (launched) return;
                        launched = true;
                        try {
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(name);
                            manager.print(name, new PrintDocumentAdapter() {
                                @Override public void onStart() { adapter.onStart(); }
                                @Override public void onLayout(PrintAttributes oldAttrs, PrintAttributes newAttrs, CancellationSignal signal, LayoutResultCallback callback, Bundle extras) {
                                    adapter.onLayout(oldAttrs, newAttrs, signal, callback, extras);
                                }
                                @Override public void onWrite(PageRange[] pages, ParcelFileDescriptor destination, CancellationSignal signal, WriteResultCallback callback) {
                                    adapter.onWrite(pages, destination, signal, callback);
                                }
                                @Override public void onFinish() { adapter.onFinish(); release(); }
                            }, new PrintAttributes.Builder().build());
                            // Accepted by Android; this does not claim the user printed/saved it.
                            call.resolve();
                        } catch (Exception error) { release(); call.reject("Unable to open Android print dialog", error); }
                    }
                });
                printView.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception error) { release(); call.reject("Unable to prepare voucher for printing", error); }
        });
    }
    private void release() { if (printView != null) { printView.destroy(); printView = null; } }
    @Override protected void handleOnDestroy() { getActivity().runOnUiThread(this::release); }
}
