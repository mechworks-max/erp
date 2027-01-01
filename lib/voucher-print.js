import { Capacitor, registerPlugin } from "@capacitor/core";
import { voucherHtml } from "./voucher-document.js";
const VoucherPrinter = registerPlugin("VoucherPrinter");
export async function printVoucher(voucher) {
    const html = voucherHtml(voucher);
    if (Capacitor.isNativePlatform()) {
        if (Capacitor.getPlatform() !== "android" || !Capacitor.isPluginAvailable("VoucherPrinter"))
            throw new Error("Update the Android app to print vouchers. This app build does not include the voucher printer.");
        await VoucherPrinter.print({ html, name: voucher.number });
        return;
    }
    // Dedicated document keeps ERP navigation out of printed/PDF output.
    const frame = document.createElement("iframe");
    frame.title = "Payment voucher print document";
    frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10000px;border:0";
    document.body.appendChild(frame);
    await new Promise((resolve, reject) => {
        frame.onload = () => {
            try {
                frame.contentWindow.focus(); frame.contentWindow.print();
                setTimeout(() => frame.remove(), 60000); resolve();
            } catch (e) { frame.remove(); reject(e); }
        };
        frame.srcdoc = html;
    });
}
