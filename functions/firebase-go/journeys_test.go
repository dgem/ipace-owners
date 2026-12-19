package ipace

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func sampleJourneySummary() journeySummary {
	bands := make([]journeyBand, 5)
	bands[1] = journeyBand{Count: 2, Metres: 20000, Seconds: 3600, EnergyWh: 4000, EnergyCount: 2}
	return journeySummary{Version: 1, Unit: "mi", Range: 200, Groups: []journeyGroup{{Period: "before", Days: 1, Bands: bands}}}
}

func TestJourneySummarySchema(t *testing.T) {
	if !sampleJourneySummary().valid() {
		t.Fatal("valid summary rejected")
	}
	for _, change := range []func(*journeySummary){
		func(s *journeySummary) { s.Unit = "London" },
		func(s *journeySummary) { s.Speed = -1 },
		func(s *journeySummary) { s.Groups[0].Fast = 3 },
		func(s *journeySummary) { s.Groups[0].Bands[0].RegenCount = 1 },
		func(s *journeySummary) { s.Groups[0].Bands[1].RegenWh = 1 },
		func(s *journeySummary) { s.Groups[0].Period = "timestamp" },
		func(s *journeySummary) { s.Groups = append(s.Groups, s.Groups[0]) },
		func(s *journeySummary) { s.Groups[0].Days = 0 },
		func(s *journeySummary) { s.Groups[0].LongDays = 2 },
		func(s *journeySummary) { s.Groups[0].Bands = s.Groups[0].Bands[:4] },
		func(s *journeySummary) { s.Groups[0].Bands[1].Metres = 1 },
		func(s *journeySummary) { s.Groups[0].Bands[1].EnergyCount = 3 },
		func(s *journeySummary) { s.Groups[0].Bands[1].ModelWh = 10000 },
		func(s *journeySummary) { s.Groups[0].Bands[1].Count = 1 << 62 },
	} {
		s := sampleJourneySummary()
		change(&s)
		if s.valid() {
			t.Fatalf("invalid summary accepted: %+v", s)
		}
	}
}

func TestAggregateJourneysSeparatesModelledVehicles(t *testing.T) {
	measured := sampleJourneySummary()
	measured.Groups[0].Middle = 2
	measured.Groups[0].Bands[1].RegenCount = 2
	measured.Groups[0].Bands[1].RegenWh = 1500
	estimated := sampleJourneySummary()
	estimated.Speed = 40
	after := estimated.Groups[0]
	after.Period = "after"
	estimated.Groups = append(estimated.Groups, after)
	totals := aggregateJourneys([]journeySummary{measured, estimated, measured, {}})
	if totals["estimated"].Vehicles != 1 || len(totals["estimated"].Groups) != 2 || totals["measured"].Vehicles != 2 {
		t.Fatal("wrong source/period grouping")
	}
	b := totals["measured"].Groups[0].Bands[1]
	if b.Count != 4 || b.Metres != 40000 || b.Seconds != 7200 || b.EnergyWh != 8000 || b.RegenWh != 3000 || b.RegenCount != 4 || totals["measured"].Groups[0].Middle != 4 {
		t.Fatalf("wrong group totals: %+v", b)
	}
	if measured.Groups[0].Bands[1].Count != 2 {
		t.Fatal("modified contribution")
	}
}

func TestJourneyAccessAndReplacement(t *testing.T) {
	origUser, origStore := journeyUser, journeyStore
	t.Cleanup(func() { journeyUser = origUser; journeyStore = origStore })
	signed := false
	member := &firebaseUser{UID: "member"}
	t.Setenv("MEMBER_FEATURE_ACCESS", `{"owners-stories":"public","incontrol-journeys":"admin,early-adopter,member-experiences-preview"}`)
	journeyUser = func(context.Context, *http.Request) (*firebaseUser, error) {
		if !signed {
			return nil, errors.New("anonymous")
		}
		return member, nil
	}
	var saved *journeySummary
	calls := 0
	journeyStore = func(_ context.Context, uid, method string, input journeyRequest) (*journeySummary, error) {
		calls++
		if uid != "member" || input.VehicleID != "car" {
			return nil, errJourneyVehicle
		}
		if method == "POST" {
			saved = input.Summary
		}
		if method == "DELETE" {
			saved = nil
		}
		return saved, nil
	}
	call := func(method, path, body string, want int) {
		t.Helper()
		w := httptest.NewRecorder()
		Api(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		if w.Code != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
	}
	const path = "/api/member/journeys"
	const admin = "/api/admin/journeys"
	const query = "?vehicleId=car"
	for _, method := range []string{"GET", "POST", "DELETE"} {
		call(method, path+query, "", 401)
	}
	call("GET", admin, "", 401)
	signed = true
	for _, method := range []string{"GET", "POST", "DELETE"} {
		call(method, path+query, "", 404)
	}
	if calls != 0 {
		t.Fatal("ordinary member reached storage")
	}
	member.Claims = map[string]any{"roles": []any{memberExperiencesPreviewRole}}
	call("GET", path+query, "", 200)
	calls = 0
	member.Claims = map[string]any{"roles": []any{"early-adopter"}}
	call("GET", admin, "", 403)
	call("PATCH", path, "", 405)
	b, _ := json.Marshal(sampleJourneySummary())
	body := `{"vehicleId":"car","summary":` + string(b) + "}"
	for _, bad := range []string{"", "null", "{}", body + body, strings.Repeat(" ", 8193) + body, strings.Replace(body, `"count":`, `"gps":[1,2],"count":`, 1), strings.Replace(body, "car", "../other", 1)} {
		call("POST", path, bad, 400)
	}
	if calls != 0 {
		t.Fatal("invalid requests reached storage")
	}
	call("GET", path+"?vehicleId=other", "", 404)
	call("POST", path, strings.Replace(body, "car", "other", 1), 404)
	call("DELETE", path+"?vehicleId=other", "", 404)
	call("POST", path, body, 200)
	call("POST", path, strings.Replace(body, `"range":200`, `"range":180`, 1), 200)
	call("GET", path+query, "", 200)
	if saved == nil || saved.Range != 180 {
		t.Fatal("summary not replaced")
	}
	call("DELETE", path+query, "", 200)
	if saved != nil {
		t.Fatal("summary not removed")
	}
}

func TestAdminJourneyTotalsOnly(t *testing.T) {
	t.Setenv("MEMBER_FEATURE_ACCESS", `{"incontrol-journeys":"off"}`)
	auth, read := journeyUser, readJourneySummaries
	t.Cleanup(func() { journeyUser = auth; readJourneySummaries = read })
	journeyUser = func(context.Context, *http.Request) (*firebaseUser, error) {
		return &firebaseUser{UID: "private-id", Claims: map[string]any{"admin": true}}, nil
	}
	blocked := httptest.NewRecorder()
	Api(blocked, httptest.NewRequest("GET", "/api/admin/journeys", nil))
	if blocked.Code != 404 {
		t.Fatal("disabled journey report available")
	}
	t.Setenv("MEMBER_FEATURE_ACCESS", `{"incontrol-journeys":"admin,early-adopter,member-experiences-preview"}`)
	readJourneySummaries = func(context.Context) ([]journeySummary, error) { return []journeySummary{sampleJourneySummary()}, nil }
	w := httptest.NewRecorder()
	Api(w, httptest.NewRequest("GET", "/api/admin/journeys", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"vehicles":1`) {
		t.Fatal("missing aggregate")
	}
	for _, field := range []string{"private-id", "vehicleId", "range", "speed", "consumptionTenths"} {
		if strings.Contains(w.Body.String(), field) {
			t.Fatal("individual identifiers or assumptions in aggregate")
		}
	}
}
