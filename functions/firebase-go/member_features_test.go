package ipace

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMemberFeatureAccessSupportsReleaseAndRoleRules(t *testing.T) {
	member := &firebaseUser{UID: "member-1", Claims: map[string]any{}}
	admin := &firebaseUser{UID: "admin-1", Claims: map[string]any{"admin": true}}
	preview := &firebaseUser{UID: "preview-1", Claims: map[string]any{"roles": []any{"early-adopter"}}}

	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"admin,early-adopter"}`)
	t.Setenv("MEMBER_FEATURE_ACCESS", "")
	if featureEnabledForUser("owners-stories", member) {
		t.Fatal("ordinary member received a preview-only feature")
	}
	if !featureEnabledForUser("owners-stories", admin) || !featureEnabledForUser("owners-stories", preview) {
		t.Fatal("admin or named preview role could not access the feature")
	}

	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"all"}`)
	if !featureEnabledForUser("owners-stories", member) {
		t.Fatal("released feature was not available to a member")
	}

	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"off"}`)
	if featureEnabledForUser("owners-stories", admin) {
		t.Fatal("disabled feature was available to an admin")
	}
	if featureEnabledForUser("owners-stories", member) {
		t.Fatal("disabled feature was available to an ordinary member")
	}

	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"unauthenticated"}`)
	if !featureEnabledForUser("owners-stories", nil) {
		t.Fatal("unauthenticated feature was unavailable to an anonymous visitor")
	}
	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"all"}`)
	if featureEnabledForUser("owners-stories", nil) {
		t.Fatal("signed-in audience rule was available anonymously")
	}
	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"all,public"}`)
	if !featureEnabledForUser("owners-stories", nil) {
		t.Fatal("anonymous audience after all was ignored")
	}
}

func TestMemberFeaturesIncludesKnownAdminBypassKeysWhenUnconfigured(t *testing.T) {
	original := memberFeaturesOptionalUser
	t.Cleanup(func() { memberFeaturesOptionalUser = original })
	memberFeaturesOptionalUser = func(context.Context, *http.Request) (*firebaseUser, error) {
		return &firebaseUser{UID: "admin", Claims: map[string]any{"admin": true}}, nil
	}
	t.Setenv("FEATURE_ACCESS", `{}`)
	request := httptest.NewRequest(http.MethodGet, "/api/member/features", nil)
	response := httptest.NewRecorder()
	MemberFeatures(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"merchandise":true`) {
		t.Fatalf("admin feature discovery omitted merchandise: status=%d body=%s", response.Code, response.Body)
	}
}

func TestMalformedMemberFeatureConfigFailsClosed(t *testing.T) {
	t.Setenv("FEATURE_ACCESS", `{broken`)
	if featureEnabledForUser("owners-stories", &firebaseUser{UID: "member", Claims: map[string]any{}}) {
		t.Fatal("malformed feature configuration enabled the feature")
	}
	if featureEnabledForUser("owners-stories", &firebaseUser{UID: "admin", Claims: map[string]any{"admin": true}}) {
		t.Fatal("malformed feature configuration enabled the feature")
	}
}

func TestMissingMemberFeatureConfigFailsClosed(t *testing.T) {
	t.Setenv("FEATURE_ACCESS", "")
	t.Setenv("MEMBER_FEATURE_ACCESS", "")
	if featureEnabledForUser("owners-stories", &firebaseUser{UID: "member", Claims: map[string]any{}}) {
		t.Fatal("missing feature configuration enabled the feature")
	}
	if featureEnabledForUser("owners-stories", &firebaseUser{UID: "admin", Claims: map[string]any{"admin": true}}) {
		t.Fatal("missing feature configuration enabled the feature")
	}
}

func TestMemberFeaturesReturnsOnlyResolvedBooleans(t *testing.T) {
	original := memberFeaturesOptionalUser
	t.Cleanup(func() { memberFeaturesOptionalUser = original })
	memberFeaturesOptionalUser = func(context.Context, *http.Request) (*firebaseUser, error) {
		return &firebaseUser{UID: "preview", Claims: map[string]any{"roles": []any{"early-adopter"}}}, nil
	}
	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"early-adopter","merchandise":"early-adopter"}`)
	request := httptest.NewRequest(http.MethodGet, "/api/member/features", nil)
	response := httptest.NewRecorder()
	MemberFeatures(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"owners-stories":true`) || !strings.Contains(response.Body.String(), `"merchandise":true`) {
		t.Fatalf("unexpected response: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestMemberFeaturesCanResolvePublicAudienceWithoutAuthentication(t *testing.T) {
	original := memberFeaturesOptionalUser
	t.Cleanup(func() { memberFeaturesOptionalUser = original })
	memberFeaturesOptionalUser = func(context.Context, *http.Request) (*firebaseUser, error) { return nil, nil }
	t.Setenv("FEATURE_ACCESS", `{"public-page":"public","owners-stories":"all"}`)
	request := httptest.NewRequest(http.MethodGet, "/api/member/features", nil)
	response := httptest.NewRecorder()
	MemberFeatures(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"public-page":true`) || !strings.Contains(response.Body.String(), `"owners-stories":false`) {
		t.Fatalf("unexpected anonymous response: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestMerchandiseAudienceTokenDoesNotConsumeReceiptBearer(t *testing.T) {
	request := httptest.NewRequest(http.MethodPost, "/api/shop/checkout", nil)
	request.Header.Set("Authorization", "Bearer opaque-order-receipt")
	user, err := optionalFeatureUser(request.Context(), request)
	if err != nil || user != nil {
		t.Fatalf("receipt bearer was treated as a Firebase token: user=%v err=%v", user, err)
	}
}

func TestFeatureAudienceAllowsEarlyAdoptersAndAdmins(t *testing.T) {
	original := featureAudienceOptionalUser
	t.Cleanup(func() { featureAudienceOptionalUser = original })
	t.Setenv("FEATURE_ACCESS", `{"owners-stories":"admin,early-adopter","merchandise":"off"}`)
	for _, user := range []*firebaseUser{
		{UID: "preview", Claims: map[string]any{"roles": []any{"early-adopter"}}},
		{UID: "admin", Claims: map[string]any{"admin": true}},
	} {
		featureAudienceOptionalUser = func(context.Context, *http.Request) (*firebaseUser, error) { return user, nil }
		response := httptest.NewRecorder()
		if !requireFeatureAudience(response, httptest.NewRequest(http.MethodGet, "/shop/", nil), "owners-stories") {
			t.Fatalf("feature gate denied %s: %s", user.UID, response.Body)
		}
	}
	featureAudienceOptionalUser = func(context.Context, *http.Request) (*firebaseUser, error) {
		return &firebaseUser{UID: "admin", Claims: map[string]any{"admin": true}}, nil
	}
	response := httptest.NewRecorder()
	if !requireFeatureAudience(response, httptest.NewRequest(http.MethodGet, "/shop/", nil), "merchandise") {
		t.Fatalf("admin did not bypass disabled rule: %s", response.Body)
	}
}

func TestStoryVisibilityNeverAllowsAnonymousAuthoring(t *testing.T) {
	for _, rule := range []string{"all", "public"} {
		t.Run(rule, func(t *testing.T) {
			t.Setenv("FEATURE_ACCESS", `{"owners-stories":"`+rule+`"}`)
			if got := featureEnabledForUser("owners-stories", nil); got != (rule == "public") {
				t.Fatalf("anonymous visibility for %s = %v", rule, got)
			}
			for _, handler := range []http.HandlerFunc{MemberStories, MemberStoryUpload, MemberStoryUploadComplete, MemberStoryWithdraw} {
				w := httptest.NewRecorder()
				handler(w, httptest.NewRequest(http.MethodPost, "/api/member/stories", strings.NewReader(`{}`)))
				if w.Code != http.StatusUnauthorized {
					t.Fatalf("anonymous authoring with %s returned %d", rule, w.Code)
				}
			}
		})
	}
}
