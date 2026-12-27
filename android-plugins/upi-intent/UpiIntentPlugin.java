package app.centering.manager.plugins;

import android.content.Intent;
import android.net.Uri;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.app.AlertDialog;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@CapacitorPlugin(name = "UpiIntent")
public class UpiIntentPlugin extends Plugin {
	@PluginMethod
	public void launchChooser(PluginCall call) {
		Intent discoveryIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("upi://pay"));
		PackageManager packageManager = getContext().getPackageManager();
		List<ResolveInfo> handlers = packageManager.queryIntentActivities(discoveryIntent, PackageManager.MATCH_DEFAULT_ONLY);
		Map<String, ResolveInfo> appsByPackage = new LinkedHashMap<>();
		for (ResolveInfo handler : handlers) {
			if (handler.activityInfo != null && handler.activityInfo.packageName != null
					&& packageManager.getLaunchIntentForPackage(handler.activityInfo.packageName) != null) {
				appsByPackage.putIfAbsent(handler.activityInfo.packageName, handler);
			}
		}
		if (appsByPackage.isEmpty()) {
			call.reject("No installed UPI apps were found.");
			return;
		}

		List<String> packages = new ArrayList<>(appsByPackage.keySet());
		List<String> labels = new ArrayList<>();
		for (ResolveInfo handler : appsByPackage.values()) labels.add(handler.loadLabel(packageManager).toString());
		getActivity().runOnUiThread(() -> new AlertDialog.Builder(getActivity())
			.setTitle("Open UPI app")
			.setItems(labels.toArray(new String[0]), (dialog, which) -> {
				String packageName = packages.get(which);
				Intent launchIntent = packageManager.getLaunchIntentForPackage(packageName);
				if (launchIntent == null) {
					launchIntent = new Intent(Intent.ACTION_MAIN);
					launchIntent.addCategory(Intent.CATEGORY_LAUNCHER);
					launchIntent.setPackage(packageName);
				}
				try {
					getActivity().startActivity(launchIntent);
					JSObject result = new JSObject();
					result.put("launched", true);
					call.resolve(result);
				} catch (Exception exception) {
					call.reject("Could not open the selected UPI app.", exception);
				}
			})
			.setNegativeButton("Cancel", (dialog, which) -> resolveCancelled(call))
			.setOnCancelListener(dialog -> resolveCancelled(call))
			.show());
	}

	private void resolveCancelled(PluginCall call) {
		JSObject result = new JSObject();
		result.put("cancelled", true);
		call.resolve(result);
	}
}
