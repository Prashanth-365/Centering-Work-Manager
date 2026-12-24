package app.centering.manager.plugins;

import android.content.Intent;
import android.net.Uri;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;

@CapacitorPlugin(name = "UpiIntent")
public class UpiIntentPlugin extends Plugin {
	@PluginMethod
	public void launch(PluginCall call) {
		String rawUrl = call.getString("url");
		if (rawUrl == null || !rawUrl.toLowerCase(Locale.ROOT).startsWith("upi://pay?")) {
			call.reject("A valid UPI payment URL is required.");
			return;
		}
		Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl));
		Intent chooser = Intent.createChooser(intent, "Pay with UPI");
		try {
			startActivityForResult(call, chooser, "handleUpiResult");
		} catch (Exception exception) {
			call.reject("No UPI payment app could be opened.", exception);
		}
	}

	@ActivityCallback
	private void handleUpiResult(PluginCall call, ActivityResult activityResult) {
		if (call == null || activityResult == null) return;
		Intent data = activityResult.getData();
		JSObject result = new JSObject();
		result.put("activityResultCode", activityResult.getResultCode());
		if (data != null && data.getData() != null) {
			Uri response = data.getData();
			result.put("response", response.toString());
			copyResponseFields(result, response.getQueryParameter("response"));
			copyQueryField(result, response, "status", "Status", "status");
			copyQueryField(result, response, "txnId", "txnId", "TxnId");
			copyQueryField(result, response, "approvalRefNo", "ApprovalRefNo", "approvalRefNo");
			copyQueryField(result, response, "txnRef", "txnRef");
		}
		if (data != null && data.getExtras() != null) {
			for (String key : data.getExtras().keySet()) {
				Object value = data.getExtras().get(key);
				if (value == null) continue;
				String lowerKey = key.toLowerCase(Locale.ROOT);
				if (key.equalsIgnoreCase("response")) {
					result.put("response", String.valueOf(value));
					copyResponseFields(result, String.valueOf(value));
				} else if (lowerKey.contains("status")) {
					result.put("status", String.valueOf(value));
				} else if (lowerKey.contains("txnid")) {
					result.put("txnId", String.valueOf(value));
				} else if (lowerKey.contains("approval")) {
					result.put("approvalRefNo", String.valueOf(value));
				} else if (lowerKey.contains("txnref")) {
					result.put("txnRef", String.valueOf(value));
				}
			}
		}
		call.resolve(result);
	}

	private void copyQueryField(JSObject target, Uri uri, String outputKey, String... queryKeys) {
		for (String queryKey : queryKeys) {
			String value = uri.getQueryParameter(queryKey);
			if (value != null) {
				target.put(outputKey, value);
				return;
			}
		}
	}

	private void copyResponseFields(JSObject target, String rawResponse) {
		if (rawResponse == null) return;
		for (String field : rawResponse.split("&")) {
			String[] parts = field.split("=", 2);
			if (parts.length != 2) continue;
			String key = Uri.decode(parts[0]).toLowerCase(Locale.ROOT);
			String value = Uri.decode(parts[1]);
			if (key.equals("status")) target.put("status", value);
			else if (key.equals("txnid")) target.put("txnId", value);
			else if (key.equals("approvalrefno")) target.put("approvalRefNo", value);
			else if (key.equals("txnref")) target.put("txnRef", value);
		}
	}
}
