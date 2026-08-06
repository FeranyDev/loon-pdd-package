/*
 * PDD package query bridge for Loon
 *
 * 功能：
 * 1. 拦截 api.pinduoduo.com 的普通请求，保存 Cookie、accesstoken、pdduid 等上下文。
 * 2. 拦截拼多多包裹接口时，额外保存完整请求模板和动态签名头。
 * 3. 访问 https://api.pinduoduo.com/loon/packages 时，主动查询包裹接口并返回 JSON。
 */

var STORE_KEY = "loon.pdd.package.context.v1";
var API_HOST = "api.pinduoduo.com";
var PACKAGE_PATH = "/api/express_trackbox/station/package";
var TRIGGER_PATH = "/loon/packages";
var INTERNAL_HEADER = "x-loon-pdd-package-internal";

run();

function run() {
  try {
    var parsed = parseUrl($request.url || "");

    if (parsed.host !== API_HOST) {
      return $done({});
    }

    if (parsed.path === TRIGGER_PATH) {
      return handleTrigger(parsed);
    }

    return captureContext(parsed);
  } catch (error) {
    console.log("[PDD Package] unexpected error: " + errorMessage(error));
    return finishJson(500, {
      success: false,
      error: "SCRIPT_ERROR",
      message: errorMessage(error)
    });
  }
}

function captureContext(parsed) {
  var requestHeaders = normalizeHeaders($request.headers || {});

  // $httpClient 发出的内部查询也可能再次触发规则，直接放行，防止覆盖模板。
  if (requestHeaders[INTERNAL_HEADER] === "1") {
    return $done({});
  }

  var context = readContext();
  var changed = false;

  changed = assignIfPresent(context, "cookie", requestHeaders.cookie) || changed;
  changed = assignIfPresent(context, "accessToken", requestHeaders.accesstoken) || changed;
  changed = assignIfPresent(context, "userAgent", requestHeaders["user-agent"]) || changed;
  changed = assignIfPresent(context, "referer", requestHeaders.referer) || changed;
  changed = assignIfPresent(context, "xPddQueries", requestHeaders["x-pdd-queries"]) || changed;
  changed = assignIfPresent(context, "pAppName", requestHeaders["p-appname"]) || changed;
  changed = assignIfPresent(context, "pddConfig", requestHeaders["pdd-config"]) || changed;
  changed = assignIfPresent(context, "xPddInfo", requestHeaders["x-pdd-info"]) || changed;

  var pdduid = getQueryParam(parsed.query, "pdduid");
  changed = assignIfPresent(context, "pdduid", pdduid) || changed;

  var bodyObject = parseJsonSafely($request.body);
  if (bodyObject && typeof bodyObject === "object") {
    changed = assignIfPresent(context, "installToken", bodyObject.install_token) || changed;
  }

  var isPackageRequest = parsed.path === PACKAGE_PATH;
  if (isPackageRequest) {
    context.packageTemplate = {
      capturedAt: new Date().toISOString(),
      url: $request.url,
      method: $request.method || "POST",
      headers: pickHeaders(requestHeaders, [
        "accesstoken",
        "cookie",
        "content-type",
        "etag",
        "pdd-config",
        "referer",
        "user-agent",
        "x-pdd-queries",
        "anti-token",
        "p-appname",
        "p-proc-time",
        "rctk",
        "rctk-sign",
        "x-b3-ptracer",
        "x-pdd-info",
        "x-yak-llt"
      ]),
      body: typeof $request.body === "string" ? $request.body : ""
    };
    changed = true;
  }

  if (changed) {
    context.updatedAt = new Date().toISOString();
    writeContext(context);
  }

  if (isPackageRequest && booleanValue(argumentValue("notify", true), true)) {
    var packageCount = "";
    $notification.post(
      "拼多多包裹插件",
      "请求模板已更新",
      "现在可访问 https://api.pinduoduo.com/loon/packages 获取 JSON" + packageCount
    );
  }

  return $done({});
}

function handleTrigger(parsed) {
  var context = readContext();
  var statusOnly = getQueryParam(parsed.query, "status") === "1";

  if (statusOnly) {
    return finishJson(200, buildStatus(context));
  }

  var fallbackPdduid = stringValue(argumentValue("pdduid", ""));
  var fallbackInstallToken = stringValue(argumentValue("install_token", ""));
  var pdduid = context.pdduid || fallbackPdduid;
  var installToken = context.installToken || fallbackInstallToken;

  var missing = [];
  if (!context.cookie) missing.push("Cookie");
  if (!context.accessToken) missing.push("accesstoken");
  if (!pdduid) missing.push("pdduid");
  if (!installToken && !(context.packageTemplate && context.packageTemplate.body)) {
    missing.push("install_token/包裹请求模板");
  }

  if (missing.length > 0) {
    return finishJson(412, {
      success: false,
      error: "CONTEXT_INCOMPLETE",
      message: "缺少查询所需上下文，请先打开拼多多 App 产生接口请求；最好再打开一次包裹页面。",
      missing: missing,
      status_url: "https://api.pinduoduo.com/loon/packages?status=1"
    });
  }

  var requestBody = buildRequestBody(context, installToken);
  var requestHeaders = buildRequestHeaders(context);
  var requestUrl = "https://" + API_HOST + PACKAGE_PATH + "?pdduid=" + encodeURIComponent(pdduid);
  var timeoutSeconds = positiveInteger(argumentValue("timeout", "15"), 15);

  $httpClient.post({
    url: requestUrl,
    timeout: timeoutSeconds * 1000,
    headers: requestHeaders,
    body: requestBody,
    "auto-cookie": false,
    "auto-redirect": true,
    alpn: "h2"
  }, function (error, response, data) {
    if (error) {
      return finishJson(502, {
        success: false,
        error: "UPSTREAM_REQUEST_FAILED",
        message: String(error),
        upstream_url: requestUrl
      });
    }

    var status = response && response.status ? response.status : 502;
    var payload = parseJsonSafely(data);

    if (!payload) {
      return finishJson(status, {
        success: false,
        error: "UPSTREAM_NOT_JSON",
        message: "拼多多接口没有返回有效 JSON。",
        upstream_status: status,
        body: typeof data === "string" ? data : ""
      });
    }

    var rawRequested = getQueryParam(parsed.query, "raw") === "1";
    var defaultOutput = stringValue(argumentValue("output", "normalized"));
    var useRaw = rawRequested || defaultOutput === "raw";

    if (useRaw) {
      return finishJson(status, payload);
    }

    return finishJson(status, normalizePackagePayload(payload));
  });
}

function buildRequestBody(context, installToken) {
  var bodyObject = null;

  if (context.packageTemplate && context.packageTemplate.body) {
    bodyObject = parseJsonSafely(context.packageTemplate.body);
  }

  if (!bodyObject || typeof bodyObject !== "object") {
    bodyObject = {
      entry_source: "8",
      dynamic_qrcode: false,
      install_token: installToken || "",
      dp_source: ""
    };
  }

  if (installToken) {
    bodyObject.install_token = installToken;
  }

  if (typeof bodyObject.entry_source === "undefined") bodyObject.entry_source = "8";
  if (typeof bodyObject.dynamic_qrcode === "undefined") bodyObject.dynamic_qrcode = false;
  if (typeof bodyObject.dp_source === "undefined") bodyObject.dp_source = "";

  return JSON.stringify(bodyObject);
}

function buildRequestHeaders(context) {
  var headers = {};
  var templateHeaders = context.packageTemplate && context.packageTemplate.headers
    ? context.packageTemplate.headers
    : {};

  Object.keys(templateHeaders).forEach(function (name) {
    var lowerName = String(name).toLowerCase();
    if (
      lowerName !== "content-length" &&
      lowerName !== "accept-encoding" &&
      lowerName !== "host" &&
      lowerName !== INTERNAL_HEADER
    ) {
      headers[lowerName] = templateHeaders[name];
    }
  });

  setHeader(headers, "content-type", "application/json");
  setHeader(headers, "cookie", context.cookie);
  setHeader(headers, "accesstoken", context.accessToken);
  setHeader(headers, "user-agent", context.userAgent);
  setHeader(headers, "referer", context.referer);
  setHeader(headers, "x-pdd-queries", context.xPddQueries);
  setHeader(headers, "p-appname", context.pAppName || "pinduoduo");
  setHeader(headers, "pdd-config", context.pddConfig);
  setHeader(headers, "x-pdd-info", context.xPddInfo);
  setHeader(headers, INTERNAL_HEADER, "1");

  return headers;
}

function normalizePackagePayload(payload) {
  var result = payload && payload.result ? payload.result : {};
  var combineList = Array.isArray(result.combine_list) ? result.combine_list : [];
  var packageOutList = Array.isArray(result.package_out_list) ? result.package_out_list : [];

  return {
    success: payload.success === true,
    error_code: payload.error_code,
    error_msg: payload.error_msg,
    fetched_at: new Date().toISOString(),
    count: typeof result.count === "number" ? result.count : combineList.length,
    stations: combineList.map(function (station) {
      var tracks = Array.isArray(station.combine_track_list) ? station.combine_track_list : [];
      return {
        station_code: station.station_code,
        station_name: station.company_name,
        address: station.address,
        contact_phone: station.contact_phone,
        pickup_mode: station.pickup_mode,
        latest_operation_time: station.latest_operation_time,
        button_text: station.button_text,
        packages: tracks.map(function (track) {
          return {
            order_sn: track.order_sn,
            shipping_id: track.shipping_id,
            shipping_name: track.shipping_name,
            tracking_number: track.tracking_number,
            pickup_code: track.pick_code,
            operation_time: track.operation_time,
            image_url: track.pic_url,
            order_count: track.order_count,
            source_type: track.source_type
          };
        })
      };
    }),
    package_out_list: packageOutList.map(function (item) {
      return {
        address: item.address,
        operation_time: item.operate_time,
        shipping_id: item.shipping_id,
        shipping_name: item.shipping_name,
        tracking_number: item.tracking_number,
        image_url: item.pic_url
      };
    })
  };
}

function buildStatus(context) {
  return {
    success: true,
    updated_at: context.updatedAt || null,
    has_cookie: !!context.cookie,
    has_access_token: !!context.accessToken,
    has_pdduid: !!(context.pdduid || argumentValue("pdduid", "")),
    has_install_token: !!(context.installToken || argumentValue("install_token", "")),
    has_package_template: !!context.packageTemplate,
    package_template_captured_at: context.packageTemplate
      ? context.packageTemplate.capturedAt || null
      : null,
    query_url: "https://api.pinduoduo.com/loon/packages",
    raw_query_url: "https://api.pinduoduo.com/loon/packages?raw=1"
  };
}

function finishJson(status, object) {
  var body;
  try {
    body = JSON.stringify(object, null, 2);
  } catch (error) {
    body = JSON.stringify({
      success: false,
      error: "JSON_SERIALIZE_FAILED",
      message: errorMessage(error)
    });
    status = 500;
  }

  return $done({
    response: {
      status: status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*"
      },
      body: body
    }
  });
}

function readContext() {
  var raw = $persistentStore.read(STORE_KEY);
  if (!raw) return {};

  try {
    var parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    console.log("[PDD Package] invalid stored context, resetting");
    return {};
  }
}

function writeContext(context) {
  var ok = $persistentStore.write(JSON.stringify(context), STORE_KEY);
  if (!ok) {
    console.log("[PDD Package] failed to write context");
  }
  return ok;
}

function normalizeHeaders(headers) {
  var normalized = {};
  Object.keys(headers || {}).forEach(function (name) {
    var value = headers[name];
    if (typeof value !== "undefined" && value !== null) {
      normalized[String(name).toLowerCase()] = String(value);
    }
  });
  return normalized;
}

function pickHeaders(headers, names) {
  var result = {};
  names.forEach(function (name) {
    if (headers[name]) result[name] = headers[name];
  });
  return result;
}

function setHeader(headers, name, value) {
  if (typeof value !== "undefined" && value !== null && String(value) !== "") {
    headers[name] = String(value);
  }
}

function assignIfPresent(target, key, value) {
  if (typeof value === "undefined" || value === null || String(value) === "") {
    return false;
  }
  var stringified = String(value);
  if (target[key] === stringified) return false;
  target[key] = stringified;
  return true;
}

function parseJsonSafely(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function parseUrl(url) {
  var matched = String(url).match(/^https?:\/\/([^/?#]+)([^?#]*)(?:\?([^#]*))?/i);
  return {
    host: matched ? matched[1].toLowerCase() : "",
    path: matched && matched[2] ? matched[2] : "/",
    query: matched && matched[3] ? matched[3] : ""
  };
}

function getQueryParam(query, name) {
  if (!query) return "";
  var parts = String(query).split("&");
  for (var i = 0; i < parts.length; i++) {
    var pair = parts[i].split("=");
    var key = decodeURIComponent((pair[0] || "").replace(/\+/g, " "));
    if (key === name) {
      return decodeURIComponent((pair.slice(1).join("=") || "").replace(/\+/g, " "));
    }
  }
  return "";
}

function argumentValue(name, fallback) {
  try {
    if (typeof $argument === "object" && $argument !== null && typeof $argument[name] !== "undefined") {
      return $argument[name];
    }
  } catch (error) {}
  return fallback;
}

function booleanValue(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    var normalized = value.toLowerCase().trim();
    if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") return true;
    if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") return false;
  }
  return fallback;
}

function positiveInteger(value, fallback) {
  var parsed = parseInt(value, 10);
  return isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function stringValue(value) {
  return typeof value === "undefined" || value === null ? "" : String(value);
}

function errorMessage(error) {
  if (!error) return "Unknown error";
  return error.message ? String(error.message) : String(error);
}
