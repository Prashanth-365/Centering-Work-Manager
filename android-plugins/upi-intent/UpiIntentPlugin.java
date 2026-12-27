package app.centering.manager.plugins;

import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "UpiIntent")
public class UpiIntentPlugin extends Plugin {
	@PluginMethod
	public void launchChooser(PluginCall call) {
		Intent upiIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("upi://pay"));
		Intent chooser = Intent.createChooser(upiIntent, "Pay by any UPI App");
		try {
			getActivity().startActivity(chooser);
			JSObject result = new JSObject();
			result.put("launched", true);
			call.resolve(result);
		} catch (Exception exception) {
			call.reject("Could not open a UPI app chooser.", exception);
		}
	}
}
